export function openJutsuSetupGuidance(status) {
  const files = Array.isArray(status?.model_files) ? status.model_files : [];
  const missingNodes = Array.isArray(status?.missing_nodes) && status.missing_nodes.length > 0;
  const missingFiles = files.some(file => file?.ready === false);
  if (missingNodes && files.length && files.every(file => file?.ready === true))
    return "Model files are present. OpenJutsu nodes are not loaded in this ComfyUI session. Open Setup for details.";
  if (missingNodes && missingFiles)
    return "OpenJutsu nodes are not loaded and model files are missing. Open Setup for details.";
  if (missingNodes) return "OpenJutsu nodes are not loaded in this ComfyUI session. Open Setup for details.";
  if (missingFiles) return "Open Setup to see which OpenJutsu model files are missing.";
  return "Open Setup to check OpenJutsu in this ComfyUI session.";
}
