// npm install gpt-tokenizer (optional). No API call or API key is needed.
import { encode } from 'gpt-tokenizer/encoding/o200k_base'
import { analyzeRequest } from 'ai-token-guard'
const report = analyzeRequest(
  { input: 'Өдрийн мэнд' },
  {
    contextWindow: 4096,
    reserveTokens: 512,
    countTokens: (text) => encode(text).length,
  },
)
console.log(report)
