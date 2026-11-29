/**
 * Where user utterances come from: typed text, or voice dictated into the same box (Web Speech API).
 * The pipeline does not care which; both end in POST /api/projects/:name/utterance with { text, channel }.
 */
export interface InputChannel {
  readonly id: 'text' | 'voice';
  readonly label: string;
  /** Whether the channel works in this browser. */
  available(): boolean;
}

export type SubmitUtterance = (text: string, channel: InputChannel['id']) => Promise<void>;
