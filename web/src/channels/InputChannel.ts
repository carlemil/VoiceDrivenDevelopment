/**
 * Where user utterances come from. v1 has only the text channel; a voice channel (Web Speech API)
 * implements the same interface later and the pipeline does not change: both end in
 * POST /api/projects/:name/utterance with { text, channel }.
 */
export interface InputChannel {
  readonly id: 'text' | 'voice';
  readonly label: string;
  /** Whether the channel works in this browser. */
  available(): boolean;
}

export type SubmitUtterance = (text: string, channel: InputChannel['id']) => Promise<void>;
