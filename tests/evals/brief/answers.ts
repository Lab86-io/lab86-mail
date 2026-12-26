import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  type ClassifierRequest,
  type ClassifierResponse,
  evaluateClassifier,
} from '../../../lib/classifier/client';

// The recorded classifier answers of the evaluation.

export class AnswerBook {
  private answers: Record<string, ClassifierResponse> = {};
  readonly used = new Set<string>();
  calls = 0;
  live = 0;
  inputTokens = 0;
  liveCostUsd = 0;
  /** Each question and answer of the run, to see why a pick is wrong. */
  readonly trace: Array<{ state: unknown; answers: ClassifierResponse['answers'] }> = [];

  constructor(
    private file: string,
    private liveKey?: string,
    /** The most that live calls may cost. */
    private budgetUsd = 1,
  ) {
    if (existsSync(file))
      for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
        const [key, answer] = JSON.parse(line) as [string, ClassifierResponse];
        this.answers[key] = answer;
      }
  }

  static key(request: Pick<ClassifierRequest, 'state' | 'questions'>) {
    return createHash('sha256')
      .update(JSON.stringify([request.state, request.questions]))
      .digest('hex')
      .slice(0, 24);
  }

  evaluate = async (request: ClassifierRequest): Promise<ClassifierResponse> => {
    const key = AnswerBook.key(request);
    this.used.add(key);
    this.calls += 1;
    let answer = this.answers[key];
    if (!answer) {
      if (!this.liveKey) throw new Error(`No recorded answer for ${key}. Run the evaluation with --live.`);
      if (this.liveCostUsd >= this.budgetUsd) throw new Error('The evaluation reached its cost limit.');
      answer = await evaluateClassifier({ ...request, apiKey: this.liveKey, timeoutMs: 30_000 });
      this.live += 1;
      // $0.042 per million input tokens, when the endpoint reports no cost.
      this.liveCostUsd += answer.usage.cost ?? (answer.usage.input_tokens * 0.042) / 1_000_000;
      this.answers[key] = answer;
    }
    this.inputTokens += answer.usage.input_tokens;
    this.trace.push({ state: request.state, answers: answer.answers });
    return structuredClone(answer);
  };

  /**
   * Writes the answers that this run used, one on each line, in a stable order.
   * `keepUnused` also keeps the answers that this run did not ask for.
   */
  save({ keepUnused = false } = {}) {
    const lines = (keepUnused ? Object.keys(this.answers) : [...this.used])
      .sort()
      .filter((key) => this.answers[key])
      .map((key) => JSON.stringify([key, compact(this.answers[key])]));
    writeFileSync(this.file, `${lines.join('\n')}\n`);
  }
}

function round(value: number) {
  return Math.round(value * 10_000) / 10_000;
}

function compact(answer: ClassifierResponse): ClassifierResponse {
  return JSON.parse(
    JSON.stringify(answer, (_key, value) => (typeof value === 'number' ? round(value) : value)),
  );
}
