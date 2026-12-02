// The AI clean-up job's stages, as the engine names them (apps/mac/src/engine/directory/ai-clean). Its own module so
// server code can read it (ai-cleanup.tsx is a client module).
export const AI_CLEAN_STAGES = ["Finding values to clean", "Rules", "Local models", "Qwen", "Updating searches"];
