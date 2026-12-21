# Speech test set

Real Tamil, English and mixed recordings from hospital staff, used to check Sarvam transcription
before and during the pilot (plan Phase 4). **Everything in this folder except this README and
`samples.example.csv` is ignored by Git and the Docker images**: recordings are personal data.

## Collecting samples

- Ask staff from several departments to record typical issues, as they would on the form: up
  to 28 seconds, in Tamil, English and a mix. Include department names, equipment and room numbers.
- Get each speaker's consent. No patient names or identifiers.
- Save the files here (`.webm`, `.m4a`, `.wav`, `.mp3` or `.ogg`), for example by recording on
  a phone, and list them in `samples.csv` (copy `samples.example.csv`):

| Column     | Meaning                                                                 |
| ---------- | ----------------------------------------------------------------------- |
| `file`     | File name in this folder                                                |
| `language` | `ta-IN`, `en-IN`, `unknown` (auto-detect) or `mixed` (Sarvam `codemix`) |
| `expected` | What was said, typed by a staff member who speaks the language          |
| `notes`    | Speaker's department, background noise, accent; no names                |

## Running

Needs `SARVAM_API_KEY` in `server/.env`. Each run costs about ₹0.49 per minute of audio.

```sh
npm run speech-eval -w server -- speech-samples --dry-run           # check the files only
npm run speech-eval -w server -- speech-samples                     # transcribe and score
npm run speech-eval -w server -- speech-samples --keyterms speech-samples/keyterms.txt --compare
```

`--compare` runs each sample without and with the keyterms (one per line), to see whether they
help before entering them on the admin **Voice** page.

The script writes `results-<time>.csv` here: the transcript, detected language, time taken, and
the character and word error rates (0 is perfect). Staff review the transcripts, especially names,
room numbers and technical words, and record their verdict. Keep the reviewed results with the
pilot records, not in Git. Delete the recordings when the pilot review is finished.
