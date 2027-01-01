"""Offline MAGI-2 runner. This file is only executed in the isolated MAGI Python."""
import asyncio
import json
import os
import sys
from pathlib import Path


def main():
    root, job = map(lambda p: Path(p).resolve(), sys.argv[1:3])
    app = root / "ComfyUI"
    os.chdir(app)
    sys.path.insert(0, str(app))
    sys.argv = ["main.py", "--offline", "--disable-dynamic-vram", "--models-directory", os.environ.get("ZURA_MAGI2_MODELS") or str(root / "models"),
                "--user-directory", str(job / "user"), "--input-directory", str(job / "input"),
                "--output-directory", str(job / "output"), "--temp-directory", str(job / "temp")]
    import comfy.options
    comfy.options.enable_args_parsing()
    import folder_paths
    folder_paths.set_input_directory(str(job / "input"))
    folder_paths.set_output_directory(str(job / "output"))
    folder_paths.set_temp_directory(str(job / "temp"))
    import nodes, execution, server
    from app.assets.manager import default_asset_manager

    async def run():
        assets = default_asset_manager()
        host = server.PromptServer(asyncio.get_running_loop(), assets)
        host.send_sync = lambda *args, **kwargs: None
        await nodes.init_extra_nodes(init_custom_nodes=True, init_api_nodes=False)
        prompt = json.loads((job / "graph.json").read_text(encoding="utf8"))
        valid = await execution.validate_prompt(job.name, prompt, None)
        if not valid[0]:
            raise ValueError("Invalid local MAGI-2 graph: " + str(valid[3])[:1200])
        if (job / "validate-only").exists():
            print("MAGI2_VALIDATED",flush=True)
            return
        import torch
        executor = execution.PromptExecutor(host,cache_args={"ram": 8, "ram_inactive": 8, "lru": 0}, asset_manager=assets)
        with torch.inference_mode():
            result = await executor.execute_async(prompt,job.name,{},valid[2])
        if not result.success:
            raise RuntimeError("The local MAGI-2 graph failed. See the worker log.")
        files = result.history_result["outputs"]["7"]["images"]
        if len(files)!=1:
            raise RuntimeError("MAGI-2 did not return one video.")
        (job / "result.json").write_text(json.dumps(files[0]),encoding="utf8")
    asyncio.run(run())


if __name__ == "__main__":
    main()
