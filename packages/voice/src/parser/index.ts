import type { VoiceCommand, VoiceIntent, ParserRule, CommandParser } from '../types.js';
import { getRules, getRuleForIntent } from './rules.js';

const customRules: ParserRule[] = [];

export const commandParser: CommandParser = {
  async parse(transcript: string): Promise<VoiceCommand> {
    const normalized = transcript.trim().toLowerCase();
    
    // Check custom rules first
    for (const rule of customRules) {
      const match = normalized.match(rule.pattern);
      if (match) {
        return {
          intent: rule.intent,
          confidence: 0.95,
          entities: rule.extract(match),
          rawTranscript: transcript,
        };
      }
    }
    
    // Check built-in rules
    for (const rule of getRules()) {
      const match = normalized.match(rule.pattern);
      if (match) {
        return {
          intent: rule.intent,
          confidence: 0.95,
          entities: rule.extract(match),
          rawTranscript: transcript,
        };
      }
    }
    
    // No match found
    return {
      intent: 'quota', // default, won't be used since confidence is 0
      confidence: 0.0,
      entities: {},
      rawTranscript: transcript,
    };
  },
  
  registerIntentRule(
    intent: VoiceIntent,
    pattern: RegExp,
    extract?: (match: RegExpMatchArray | null) => Record<string, string>
  ): void {
    const existingIndex = customRules.findIndex((r) => r.intent === intent);
    const newRule: ParserRule = {
      intent,
      pattern,
      extract: extract ?? (() => ({})),
    };
    
    if (existingIndex >= 0) {
      customRules[existingIndex] = newRule;
    } else {
      customRules.push(newRule);
    }
  },
};

export { getRules, getRuleForIntent };