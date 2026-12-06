export type ArmedAt = number | null
export type TranscriptPath = string | null

declare module 'claude-code' {
  interface PluginState {
    'exit-clean-win': {
      armedAt: ArmedAt
      transcriptPath: TranscriptPath
    }
  }
}
