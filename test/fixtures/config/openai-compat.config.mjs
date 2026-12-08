// The OpenAI adapter pointed at Gemini's OpenAI-compatible endpoint (task 3.10 comparison).
export default {
  llm: {
    provider: 'openai',
    model: 'gemini-3.1-flash-lite',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    apiKeyEnv: 'GEMINI_API_KEY',
    maxRpm: 12,
  },
};
