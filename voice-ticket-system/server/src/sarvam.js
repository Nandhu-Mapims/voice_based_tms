const EXTENSIONS = {
  'audio/webm': 'webm',
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
};

/** @param {{ apiKey: string, model: string }} sarvam */
export async function transcribe(audio, mimeType, languageCode, sarvam) {
  if (!sarvam.apiKey) throw new Error('Sarvam API key is not configured');
  const form = new FormData();
  form.append(
    'file',
    new Blob([audio], { type: mimeType }),
    `ticket.${EXTENSIONS[mimeType] ?? 'webm'}`,
  );
  form.append('model', sarvam.model);
  form.append('language_code', languageCode);
  form.append('mode', 'transcribe');
  const response = await fetch('https://api.sarvam.ai/speech-to-text', {
    method: 'POST',
    headers: { 'api-subscription-key': sarvam.apiKey },
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Transcription failed (${response.status})`);
  const result = await response.json();
  if (!result.transcript?.trim()) throw new Error('No speech detected');
  return { transcript: result.transcript, languageCode: result.language_code || languageCode };
}
