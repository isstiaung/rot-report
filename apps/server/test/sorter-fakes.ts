import type { Env } from '../src/env';
import type { Settings } from '../src/settings';

export interface ClefCall {
  model: string;
  input: { model: string; state: string; questions: Record<string, { criteria: Record<string, string> }> };
}

/** Clef's id for one of the user's topics (src/sort.ts clefTopicIds). */
export const topicId = (settings: Settings, topic: string) => `t${settings.topics.indexOf(topic)}`;

/** A Clef answer: one category with probability p, one topic (or "none"). */
export function clefAnswer(category: string, topic = 'none', p = 0.9, quality?: string) {
  const choice = (c: string, prob: number, rest: string) => ({ type: 'choice', choice: c, probabilities: { [c]: prob, [rest]: 1 - prob }, confidence: prob });
  return {
    model: 'clef-2',
    answers: {
      category: choice(category, p, category === 'other' ? 'news' : 'other'),
      topic: choice(topic, 0.8, topic === 'none' ? 't0' : 'none'),
      ...(quality ? { quality: choice(quality, 0.9, 'not_applicable') } : {}),
    },
    usage: { input_tokens: 900, output_tokens: 4 },
  };
}

/** A fake Workers AI binding: records every call, answers from `reply`, never touches the network. */
export function fakeAi(reply: (state: string, call: ClefCall) => unknown) {
  const calls: ClefCall[] = [];
  const AI = {
    async run(model: string, input: ClefCall['input']) {
      const call = { model, input };
      calls.push(call);
      const r = reply(input.state, call);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return { calls, AI: AI as unknown as Env['AI'], states: () => calls.map((c) => c.input.state) };
}
