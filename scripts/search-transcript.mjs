import fs from 'node:fs';
import readline from 'node:readline';

async function searchTranscript() {
  const filePath = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.system_generated\\logs\\transcript.jsonl';
  const fileStream = fs.createReadStream(filePath);
  const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

  let lineNum = 0;
  for await (const line of rl) {
    lineNum++;
    if (line.includes('cg_picker_opened') || line.includes('cg_picker') || line.includes('open country picker') || line.includes('disclosure ARROW')) {
      console.log(`Line ${lineNum}:`, line.slice(0, 300));
    }
  }
}

searchTranscript().catch(console.error);
