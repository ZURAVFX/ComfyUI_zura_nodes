"""Local FastH3 OmniRef video recipe. Keep sparse attention upstream of Fun."""
CHECKPOINT = "fasth3_omniref_8step_pruned_int8_convrot.safetensors"


def vsa(node, model, key="sparse"):
    return node(key, "BlockSparseAttention", model=model, selection="vsa",
                start_percent=0., end_percent=1., min_tokens=12288,
                dense_blocks="", extra_tokens=0, sink_conditioning="exact_kv_and_rows",
                verbose=False, **{"selection.keep_percent": 10.})
