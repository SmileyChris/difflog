/**
 * OpenAI Responses API client
 */

export interface OpenAIResponse {
  status?: string;
  incomplete_details?: { reason?: string } | null;
  output?: {
    type: string;
    content?: {
      type: string;
      text?: string;
      refusal?: string;
      annotations?: { type: string; url?: string; title?: string }[];
    }[];
  }[];
  usage?: { input_tokens: number; output_tokens: number };
}

export function callOpenAI(apiKey: string, body: Record<string, unknown>, timeout: number): Promise<Response> {
  return fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    // Responses are stored by OpenAI unless told otherwise
    body: JSON.stringify({ store: false, ...body }),
    signal: AbortSignal.timeout(timeout),
  });
}

/** `text` setting that holds the answer to a schema. Strict mode needs every property in `required`. */
export function jsonFormat(name: string, schema: object) {
  return {
    format: { type: 'json_schema', name, strict: true, schema: { ...schema, additionalProperties: false } },
  };
}

/** Content parts of all assistant messages, skipping reasoning and tool-call items. */
export function openAIContent(response: OpenAIResponse) {
  return (response.output ?? [])
    .filter(item => item.type === 'message')
    .flatMap(item => item.content ?? []);
}

export function openAIText(response: OpenAIResponse): string {
  return openAIContent(response)
    .filter(part => part.type === 'output_text')
    .map(part => part.text ?? '')
    .join('');
}
