"""Private Plate worker. Only the selected working tensors and the fixed render recipe are staged."""

import asyncio
import copy
import hashlib
import json
from contextlib import asynccontextmanager
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from time import monotonic

from .director_cloud_api import CloudError
from .director_cloud_graph import shot_fingerprint
from .director_shared_jobs import recipe
from .plate_guide_file import _CHUNK, ZuraPlateGuideFile
from .shared_plate import (
    _ADAPTERS,
    SharedPlateJobs,
    _originals,
    _plate,
    _positions,
    _workflow,
    describe_plate,
)


def private_graph(plan):
    describe_plate(plan)
    if plan["stock"]:
        raise ValueError("Private workers use the Studio adapter matching the local recipe.")
    graph = _workflow(plan, _ADAPTERS[plan["mode"]])
    if "mask_video" in graph:
        del graph["mask_video"]
        graph["grow_mask"]["inputs"]["mask"] = ["mask", 1]
    for key, node in list(graph.items()):
        if key in ("mask", "source") or key.startswith("clean_"):
            graph[key] = {"class_type": ZuraPlateGuideFile.__name__, "inputs": {}}
    graph["memory"] = {
        "class_type": "ZuraPaintoutGuideMemory",
        "inputs": {"model": ["lora", 0], "query_chunk": 1024},
    }
    graph["sample"]["inputs"]["model"] = ["memory", 0]
    return graph


def describe_private(plan, root=None):
    graph = private_graph(plan)
    names = sorted({n["class_type"] for n in graph.values()})
    models = sorted(
        {
            v
            for n in graph.values()
            for k, v in n["inputs"].items()
            if k in ("unet_name", "lora_name", "clip_name", "vae_name")
        }
    )
    return {
        **describe_plate(plan),
        "engine": "ltx",
        "nodes": names,
        "models": models,
        "adapter": _ADAPTERS[plan["mode"]],
    }


def pack_guide(graph, files, folder, key, pixels):
    array = pixels.detach().cpu().contiguous().numpy().astype("<f4", copy=False)
    frames, height, width = array.shape[:3]
    data = memoryview(array).cast("B")
    inputs = graph[key]["inputs"]
    inputs.update(
        frames=frames,
        width=width,
        height=height,
        kind="mask" if array.ndim == 3 else "image",
        sha256=hashlib.sha256(data).hexdigest(),
    )
    for i, start in enumerate(range(0, len(data), _CHUNK)):
        name = f"{key}-{i}.zplate"
        files[name] = folder / name
        files[name].write_bytes(data[start : start + _CHUNK])
        inputs[f"part_{i}"] = name


class PrivatePlateJobs(SharedPlateJobs):
    def __init__(self, root, inputs, outputs):
        from .plate_cloud_settings import PlateCloudSettings

        super().__init__(root, inputs, outputs)
        self.settings = PlateCloudSettings()

    async def client(self, refresh=False):
        return self.settings.check(engine="ltx")

    def _describe(self, graph):
        return describe_private(graph)

    def _originals(self, graph):
        return _originals(graph)

    def _compile(self, graph, folder):
        from ..paintout.paintout import ZuraPaintoutAnchors

        workflow = private_graph(graph)
        original = self._originals(graph)
        plate = _plate(graph)
        files = {}
        pack_guide(workflow, files, folder, "source", plate["_work_images"])
        if graph["mode"] == "targeted":
            pack_guide(workflow, files, folder, "mask", plate["_work_mask"])
            anchors, _ = ZuraPaintoutAnchors().load(plate, json.dumps(graph["anchors"]))
            if [(f, s) for f, _, s in anchors] != _positions(graph):
                raise ValueError("Clean frame timing differs from the reviewed shot.")
            for i, (_, image, _) in enumerate(anchors):
                pack_guide(workflow, files, folder, f"clean_{i}", image)
        if self._originals(graph) != original:
            raise ValueError("The source changed while preparing the private worker inputs.")
        return workflow, files, original

    def _bind(self, workflow, handles):
        bound = copy.deepcopy(workflow)
        used = set()
        for node in bound.values():
            if node["class_type"] != ZuraPlateGuideFile.__name__:
                continue
            for key, name in node["inputs"].items():
                if key.startswith("part_"):
                    used.add(name)
                    node["inputs"][key] = handles[name]
        if used != set(handles):
            raise ValueError("The private worker inputs do not match the reviewed guides.")
        return bound

    async def review(self, graph, quality=None):
        if quality:
            raise ValueError("Use the Studio Plate sampling settings.")
        report = await asyncio.to_thread(self._describe, graph)
        endpoint = self.settings.check(report).endpoint
        self.root.mkdir(parents=True, exist_ok=True)
        temp = TemporaryDirectory(dir=self.root, prefix="private-review-")
        try:
            async with self.compiling:
                folder = Path(temp.name).resolve()
                workflow, files, source = await asyncio.to_thread(self._compile, graph, folder)
                if not files or any(
                    path.resolve() != path
                    or not path.is_relative_to(folder)
                    or not path.is_file()
                    or path.stat().st_nlink != 1
                    for path in files.values()
                ):
                    raise ValueError("A private input could not be isolated for upload.")
                digest = await asyncio.to_thread(shot_fingerprint, workflow, files, endpoint)
            if len(self.reviews) >= 3:
                self.expire(next(iter(self.reviews)))
            ticket = token_hex(32)
            self.reviews[ticket] = {
                "temp": temp,
                "expires": monotonic() + 300,
                "workflow": workflow,
                "files": files,
                "source": source,
                "identity": recipe(graph, {}),
                "endpoint": endpoint,
                "principal": endpoint,
                "digest": digest,
            }
            asyncio.get_running_loop().call_later(300, self.expire, ticket)
            return {
                **report,
                "private": True,
                "configured": True,
                "fingerprint": ticket,
                "endpoint": endpoint,
                "sharedMediaCount": len(files),
                "sharedBytes": sum(p.stat().st_size for p in files.values()),
            }
        except BaseException:
            temp.cleanup()
            raise

    @asynccontextmanager
    async def connection(self, record):
        try:
            if record.get("attempted"):
                client = self.settings.client(record["endpoint"])
            else:
                client = self.settings.check(await asyncio.to_thread(self._describe, record["plate"]))
            if client.endpoint != record["endpoint"]:
                raise CloudError("Reconnect the reviewed private worker before continuing.")
            async with client:
                yield client
        finally:
            held = self.staged.pop(record["id"], None)
            if held:
                held[0]["temp"].cleanup()

    async def stage(self, identity, record, client):
        if identity not in self.staged:
            raise CloudError("Studio restarted before upload. Review the plate again.")
        review, graph = self.staged[identity]
        workflow, files = review["workflow"], review["files"]
        if (
            client.endpoint != review["endpoint"]
            or await asyncio.to_thread(self._originals, graph) != review["source"]
            or await asyncio.to_thread(shot_fingerprint, workflow, files, client.endpoint) != record["approved"]
        ):
            raise ValueError("The reviewed plate, files or worker changed. Review again.")
        handles = {}
        for i, (name, path) in enumerate(files.items()):
            if self.canceled_before_submit(identity):
                return
            self.change(identity, message=f"Uploading private input {i + 1} of {len(files)}.")
            handles[name] = await client.upload(path, f"{identity}-{i}{path.suffix.lower()}")
        return self._bind(workflow, handles)
