"""Comfy Router transport. Never send credentials to a result URL or docs host."""
import asyncio
import json
import re
from decimal import Decimal
from urllib.parse import parse_qs, unquote, urlsplit

import aiohttp

MODEL = "minimax/minimax-h3"
BASE = "https://api.comfy.org/v2/models/" + MODEL
TARIFF = "https://docs.comfy.org/tutorials/partner-nodes/pricing.md"
BILLING = "https://docs.comfy.org/development/comfy-router/pricing.md"
COVERAGE = "https://docs.comfy.org/development/comfy-router/providers.md"
PROVIDERS = {"fal", "higgsfield", "minimax", "pika", "runware", "tencent", "wavespeed"}


def validate_result_url(url):
    """Only fetch provider output from Comfy or its signed partner storage."""
    error = "Unexpected cloud video host. Check the existing request in Comfy."
    if not isinstance(url, str) or len(url) > 16384 or any(ord(c) < 33 or ord(c) == 127 for c in url):
        raise ValueError(error)
    try:
        parsed = urlsplit(url)
        if (parsed.scheme != "https" or parsed.fragment or parsed.username is not None
                or parsed.password is not None or parsed.port is not None):
            raise ValueError(error)
        if parsed.netloc in {"storage.comfy.org", "api.comfy.org"}:
            return url
        # The actual Router H3 output is a signed Google Cloud Storage URL.
        # Reject arbitrary buckets, encoded traversal and re-encoded paths.
        path = unquote(parsed.path, errors="strict")
        if (parsed.netloc != "storage.googleapis.com"
                or not parsed.path.startswith("/partner-nodes-assets/")
                or "%" in path or chr(92) in path or any(ord(c) < 32 for c in path)
                or any(part in ("", ".", "..") for part in path[1:].split("/"))):
            raise ValueError(error)
        params = parse_qs(parsed.query, max_num_fields=32)
        if not all(len(params.get(k, [])) == 1 for k in ("GoogleAccessId", "Signature", "Expires")):
            raise ValueError(error)
        if not params["Expires"][0].isdigit():
            raise ValueError(error)
        return url
    except (ValueError, UnicodeError):
        raise ValueError(error) from None


def providers(markdown):
    # Starred routes have narrower limits. Do not risk dropping shot controls.
    names = []
    for row in markdown.splitlines():
        cells = [cell.strip() for cell in row.strip().strip("|").split("|")]
        if cells[0] == "Model / provider":
            names = [name.strip("*").lower() for name in cells[1:]]
        elif f"/models/{MODEL}/code.md)" in cells[0]:
            return [name for name, mark in zip(names, cells[1:]) if mark == "✓" and name in PROVIDERS]
    return []


def price(quote, provider):
    if (quote.get("model") != MODEL or quote.get("currency") != "USD"
            or quote.get("provider") not in ({provider} if provider else PROVIDERS | {"comfy"})):
        raise ValueError("Unmatched H3 estimate.")
    source = quote.get("source")
    if source not in ("exact", "estimated", "free"):
        raise ValueError("H3 pricing is unavailable.")
    def amount(key):
        value = str(quote.get(key))
        if not re.fullmatch(r"\d{1,8}(\.\d{1,8})?", value):
            raise ValueError("Missing H3 price.")
        return Decimal(value)
    cost = amount("max_amount" if source == "estimated" else "amount")
    if (cost == 0) != (source == "free") or (source == "estimated" and amount("min_amount") > cost):
        raise ValueError("Inconsistent H3 estimate.")
    return cost


def published_range(payload, tariff, billing):
    """Match ComfyUI's H3 price badge for reference-video quantities unknown to Router."""
    body = json.loads(payload)
    duration = body["duration"]
    resolution = body["resolution"]
    videos = sum(item.get("role") == "reference_video" for item in body["content"])
    images = sum(item.get("role") == "reference_image" for item in body["content"])
    if resolution not in ("768P", "2K") or not 4 <= duration <= 15 or videos > 3 or images > 9:
        raise ValueError("Unsupported H3 pricing inputs.")
    conversion = re.search(r"(\d+) credits = \\\$1 USD", billing)
    category = "Reference" if len(body["content"]) > 1 else "Text"
    prefix = f"| MiniMax H3 {category} to Video | MiniMax H3 | {resolution} | "
    row = next((line[len(prefix):] for line in tariff.splitlines() if line.startswith(prefix)), "")
    rates = re.fullmatch(r"(\d+(?:\.\d+)?) / sec(?:, plus (\d+(?:\.\d+)?) / image over 5)? \|", row)
    if not conversion or not rates or (category == "Reference" and not rates[2]):
        raise ValueError("Comfy's published H3 rates are unavailable.")
    if videos:
        terms = next((line for line in tariff.splitlines()
                      if line.startswith("| MiniMax H3 Reference to Video | Adds ")), "")
        if ("Each reference video counts as at least 2 seconds, up to 15 seconds total." not in terms
                or f"**{rates[1]}** credits/sec at {resolution}" not in terms
                or f"Adds **{rates[2]}** credits per reference image beyond 5." not in terms):
            raise ValueError("Cannot verify H3 reference-video charges. Use Local or check the price again later.")
    per_usd, rate, extra = Decimal(conversion[1]), Decimal(rates[1]), Decimal(rates[2] or "0")
    if per_usd <= 0 or rate <= 0 or (images > 5 and extra <= 0):
        raise ValueError("Invalid H3 rate.")
    base = duration * rate + max(0, images - 5) * extra
    low, high = base + 2 * videos * rate, base + (15 if videos else 0) * rate
    return {"usd": str(round(high / per_usd, 6)), "min_usd": str(round(low / per_usd, 6)),
            "min_credits": str(low), "max_credits": str(high), "pricing": "published",
            "provider": "", "quoted_provider": "Comfy default", "compared": 1}


async def published_price(session, payload):
    async def read(url):
        async with session.get(url, allow_redirects=False, timeout=12) as response:
            if response.status != 200:
                raise ValueError("Could not verify Comfy's published prices.")
            return await response.text()
    tariff, billing = await asyncio.gather(read(TARIFF), read(BILLING))
    return published_range(payload, tariff, billing)


class Router:
    def __init__(self, auth):
        self.auth = auth

    async def call(self, session, method, path, *, payload=None, provider="", key=None):
        headers = {**self.auth, "Content-Type": "application/json"}
        if key:
            headers["Idempotency-Key"] = key
        params = {"model_provider": provider} if provider else {}
        if method == "POST" and path == "/requests":
            params["reject_unknown_fields"] = "true"
        async with session.request(method, BASE + path, params=params, headers=headers, data=payload,
                                   allow_redirects=False) as response:
            if response.status == 401:
                raise ValueError("Your Comfy session expired. Sign in again to use Comfy Credits.")
            if response.status == 402 or response.headers.get("X-Comfy-Error-Type") == "insufficient_credits":
                raise ValueError("Your Comfy workspace has insufficient credits. Check its balance or use Local.")
            if response.status == 403:
                raise ValueError("This Comfy workspace cannot access H3 through Router. Check workspace permissions or use Local.")
            if not 200 <= response.status < 300:
                raise ValueError(f"Comfy Router returned HTTP {response.status}. Check workspace access, credits and H3 media limits.")
            if response.headers.get("X-Comfy-Router-Dropped-Params", "[]") not in ("", "[]"):
                raise ValueError("This provider dropped shot settings. Check the run in Comfy before retrying.")
            data = await response.json(content_type=None)
            if not isinstance(data, dict):
                raise ValueError("Unexpected Comfy Router response.")
            return data

    async def quote(self, payload):
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=90)) as session:
            routes = [""]
            try:
                async with session.get(COVERAGE, allow_redirects=False, timeout=6) as response:
                    if response.status == 200:
                        routes.extend(providers(await response.text()))
            except (aiohttp.ClientError, asyncio.TimeoutError, UnicodeError):
                pass

            async def estimate(provider):
                quote = await self.call(session, "POST", "/estimate", payload=payload, provider=provider)
                if (not provider and quote.get("source") == "unknown" and quote.get("model") == MODEL
                        and quote.get("currency") == "USD" and quote.get("provider") in ("comfy", "minimax")
                        and quote.get("reason") in ("not_quotable", "unpriced_model")):
                    return await published_price(session, payload)
                return price(quote, provider), provider, quote

            outcomes = await asyncio.gather(*(estimate(p) for p in routes), return_exceptions=True)
            valid = [result for result in outcomes if isinstance(result, tuple)]
            # Prefer Router estimates whenever any compatible provider can quote.
            if not valid and isinstance(outcomes[0], dict):
                return outcomes[0]
            if not valid:
                error = outcomes[0]
                detail = str(error) if isinstance(error, ValueError) else "Check the network connection."
                raise ValueError(f"No usable H3 price. {detail} No render was submitted.")
            cost, provider, chosen = min(valid, key=lambda result: result[0])
            result = {"provider": provider, "quoted_provider": chosen["provider"],
                      "usd": format(cost, "f"), "compared": len(valid)}
            if chosen["source"] == "estimated":
                result["min_usd"] = str(chosen["min_amount"])
            elif re.fullmatch(r"\d{1,12}(\.\d{1,8})?", str(chosen.get("credits", ""))):
                result["credits"] = str(chosen["credits"])
            return result

    async def submit(self, session, payload, provider, identity):
        result = await self.call(session, "POST", "/requests", payload=payload, provider=provider, key=identity)
        request_id = result.get("request_id", "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", request_id):
            raise ValueError("No valid cloud receipt. Check Comfy usage before starting another shot.")
        return request_id

    async def cancel(self, request_id):
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=20)) as session:
            await self.call(session, "PUT", f"/requests/{request_id}/cancel")

    async def download(self, session, request_id, target):
        path = f"/requests/{request_id}"
        status = await self.call(session, "GET", path + "/status")
        if status.get("request_id") != request_id or status.get("status") not in ("IN_QUEUE", "IN_PROGRESS", "COMPLETED"):
            raise ValueError("Unexpected H3 status receipt.")
        if status["status"] != "COMPLETED":
            return False
        if status.get("error_type") == "cancelled":
            raise ValueError("Comfy confirmed that this shot was cancelled.")
        if status.get("error_type") == "insufficient_credits":
            raise ValueError("Your Comfy workspace has insufficient credits. Check its balance or use Local.")
        if status.get("error_type"):
            raise ValueError("Cloud generation did not complete. Check the request in Comfy before retrying.")
        result = await self.call(session, "GET", path)
        task = result.get("task") or {}
        if task.get("status") != "succeeded" or task.get("error"):
            raise ValueError("H3 returned no completed video.")
        url = validate_result_url((task.get("content") or {}).get("url"))
        # Keep signed query bytes intact and never forward the Comfy bearer.
        from yarl import URL
        async with session.get(URL(url, encoded=True), allow_redirects=False) as response:
            if response.status != 200:
                raise ValueError("Could not download the finished shot from Comfy.")
            with target.open("wb") as output:
                async for chunk in response.content.iter_chunked(1024 * 1024):
                    if output.tell() + len(chunk) > 512 * 1024**2:
                        raise ValueError("Cloud result exceeds the 512 MiB download limit.")
                    output.write(chunk)
        with target.open("rb") as stream:
            if stream.read(8)[4:] != b"ftyp":
                raise ValueError("Comfy did not return an MP4 video.")
        return True
