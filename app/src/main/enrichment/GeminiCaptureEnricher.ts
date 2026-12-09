import { readFile } from 'node:fs/promises';
import {
  GoogleGenAI,
  ThinkingLevel,
  type GenerateContentResponse,
  type Part,
} from '@google/genai';
import { errorMessage } from '../capture/util';
import { truncate } from '../capture/util';
import { captureTriggers } from '../capture/util';
import { geminiApiKey } from '../capture/util';
import type {
  CaptureActionLabel,
  CaptureEnrichment,
  CaptureRecord,
  CaptureTrigger,
  CaptureSemanticTreeUpdate,
  SemanticUiTreeNode,
  TargetInfo,
} from '../capture/protocol';
import {
  buildCaptureChunkEnrichmentPrompt,
  semanticContextKey,
} from './prompts';
import {
  DENSE_IMAGE_CAPTION_SCHEMA,
  parseGeminiEnrichmentResponse,
  type GeminiActionCaption,
  type GeminiTreeUpdate,
  type GeminiUiTreeNode,
} from './schema';

export interface CaptureEnricher {
  enrichChunk(
    chunk: CaptureEnrichmentChunk,
  ): Promise<CaptureEnrichmentAssignment[]>;
}

export interface CaptureEnrichmentChunk {
  records: CaptureRecord[];
  previousTarget?: TargetInfo;
  reason?: string;
}

export interface CaptureEnrichmentAssignment {
  record: CaptureRecord;
  enrichment: CaptureEnrichment;
}

type GeminiCaptureEnricherOptions = {
  apiKey?: string;
  model?: string;
};

const DEFAULT_MODEL = 'gemini-3.1-flash-lite';
const PROVIDER = 'google-genai' as const;
const THINKING_CONFIG = { thinkingLevel: ThinkingLevel.MINIMAL } as const;

export class GeminiCaptureEnricher implements CaptureEnricher {
  private readonly model: string;
  private readonly apiKey?: string;
  private readonly client?: GoogleGenAI;
  private readonly semanticHistoryByContext = new Map<
    string,
    CaptureSemanticTreeUpdate[]
  >();

  /**
   * Undefined without a key, rather than an enricher that marks everything
   * skipped: a skip is final, and those captures would never be captioned once
   * a key is added. Left uncaptioned, the backfill finds them on the next launch.
   */
  static create(model?: string): GeminiCaptureEnricher | undefined {
    const apiKey = geminiApiKey();
    if (!apiKey) {
      console.warn(
        '[enrichment] No Gemini API key (GEMINI_API_KEY) is configured; captions are off.',
      );
      return undefined;
    }
    return new GeminiCaptureEnricher({
      apiKey,
      model: normalizeGoogleModelName(firstNonEmpty(model) ?? DEFAULT_MODEL),
    });
  }

  constructor(options: GeminiCaptureEnricherOptions = {}) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_MODEL;
    if (this.apiKey) {
      this.client = new GoogleGenAI({ apiKey: this.apiKey });
    }
  }

  async enrichChunk(
    chunk: CaptureEnrichmentChunk,
  ): Promise<CaptureEnrichmentAssignment[]> {
    if (chunk.records.length === 0) return [];

    try {
      if (!this.apiKey || !this.client) {
        return this.skippedChunk(chunk, 'No Gemini API key is configured.');
      }

      const screenshotRecords = chunk.records.filter(
        (record) => record.screenshot?.path,
      );
      if (screenshotRecords.length === 0) {
        return this.skippedChunk(chunk, 'Capture chunk has no screenshots.');
      }

      const parts = await this.captureChunkParts(chunk);
      const response = await this.client.models.generateContent({
        model: this.model,
        contents: parts,
        config: {
          responseMimeType: 'application/json',
          responseSchema: DENSE_IMAGE_CAPTION_SCHEMA,
          thinkingConfig: THINKING_CONFIG,
          maxOutputTokens: 12000,
        },
      });

      return this.completeChunkFromResponse(response, chunk);
    } catch (error) {
      return this.failedChunk(chunk, error);
    }
  }

  private async captureChunkParts(
    chunk: CaptureEnrichmentChunk,
  ): Promise<Part[]> {
    const parts: Part[] = [];
    for (let index = 0; index < chunk.records.length; index += 1) {
      const record = chunk.records[index];
      parts.push({ text: `Frame ${index + 1} screenshot follows.` });
      if (!record.screenshot?.path) {
        parts.push({ text: `Frame ${index + 1} has no screenshot file.` });
        continue;
      }
      parts.push({
        inlineData: {
          data: await readFile(record.screenshot.path, 'base64'),
          mimeType: 'image/png',
        },
      });
    }
    parts.push({
      text: buildCaptureChunkEnrichmentPrompt({
        ...chunk,
        semanticHistoryByContext: this.semanticHistoryForRecords(chunk.records),
      }),
    });
    return parts;
  }

  private completeChunkFromResponse(
    response: GenerateContentResponse,
    chunk: CaptureEnrichmentChunk,
  ): CaptureEnrichmentAssignment[] {
    const text = response.text;
    if (!text) {
      throw new Error('Gemini response did not contain text');
    }

    const parsed = parseGeminiEnrichmentResponse(text);
    const denseCaption = parsed.dense_caption.trim() || undefined;
    const generatedAt = new Date().toISOString();
    const assignments = chunk.records.map(
      (record): CaptureEnrichmentAssignment => ({
        record,
        enrichment: {
          status: 'complete',
          provider: PROVIDER,
          model: this.model,
          generatedAt,
          denseCaption,
        },
      }),
    );

    const warnings: string[] = [];
    const treeUpdatesByFrame = new Map<number, CaptureSemanticTreeUpdate>();
    for (const update of parsed.tree_updates) {
      if (update.frame < 1 || update.frame > chunk.records.length) {
        warnings.push(
          `Dropped ungrounded Gemini tree update for frame ${update.frame}.`,
        );
        continue;
      }

      const record = chunk.records[update.frame - 1];
      const treeUpdate = toSemanticTreeUpdate(
        update,
        semanticContextKey(record.target),
      );
      treeUpdatesByFrame.set(update.frame, treeUpdate);
      this.rememberSemanticTreeUpdate(treeUpdate);
    }

    assignments.forEach((assignment, index) => {
      assignment.enrichment.semanticTreeUpdate = treeUpdatesByFrame.get(
        index + 1,
      );
    });

    for (const caption of parsed.actions) {
      const grounded = groundFrameAction(caption, chunk.records);
      if (!grounded.action || grounded.assignmentIndex === undefined) {
        warnings.push(
          grounded.warning ??
            `Dropped ungrounded Gemini action "${truncate(caption.caption, 80)}".`,
        );
        continue;
      }

      const enrichment = assignments[grounded.assignmentIndex].enrichment;
      enrichment.actions = [...(enrichment.actions ?? []), grounded.action];
    }

    if (warnings.length > 0) {
      for (const assignment of assignments) {
        assignment.enrichment.warnings = [
          ...(assignment.enrichment.warnings ?? []),
          ...warnings,
        ];
      }
    }

    return assignments;
  }

  private semanticHistoryForRecords(
    records: CaptureRecord[],
  ): ReadonlyMap<string, CaptureSemanticTreeUpdate[]> {
    const history = new Map<string, CaptureSemanticTreeUpdate[]>();
    for (const record of records) {
      const key = semanticContextKey(record.target);
      if (!history.has(key))
        history.set(key, this.semanticHistoryByContext.get(key) ?? []);
    }
    return history;
  }

  private rememberSemanticTreeUpdate(update: CaptureSemanticTreeUpdate): void {
    const key = update.contextKey;
    if (!key) return;

    const history = this.semanticHistoryByContext.get(key) ?? [];
    this.semanticHistoryByContext.set(key, [...history, update].slice(-5));
  }

  private skippedChunk(
    chunk: CaptureEnrichmentChunk,
    reason: string,
  ): CaptureEnrichmentAssignment[] {
    return chunk.records.map((record) => ({
      record,
      enrichment: {
        status: 'skipped',
        provider: PROVIDER,
        model: this.model,
        generatedAt: new Date().toISOString(),
        error: reason,
      },
    }));
  }

  private failedChunk(
    chunk: CaptureEnrichmentChunk,
    error: unknown,
  ): CaptureEnrichmentAssignment[] {
    return chunk.records.map((record) => ({
      record,
      enrichment: {
        status: 'failed',
        provider: PROVIDER,
        model: this.model,
        generatedAt: new Date().toISOString(),
        error: errorMessage(error),
      },
    }));
  }
}

function toSemanticTreeUpdate(
  update: GeminiTreeUpdate,
  contextKey: string,
): CaptureSemanticTreeUpdate {
  return {
    kind: update.kind,
    reason: update.reason.trim() || undefined,
    contextKey,
    tree: update.tree?.map(toSemanticUiTreeNode),
  };
}

function toSemanticUiTreeNode(node: GeminiUiTreeNode): SemanticUiTreeNode {
  return {
    uiElement: node.ui_element,
    content: node.content,
    isUserFocused: node.is_user_focused,
    children: node.children?.map(toSemanticUiTreeNode),
  };
}

function groundFrameAction(
  caption: GeminiActionCaption,
  records: CaptureRecord[],
): { action?: CaptureActionLabel; assignmentIndex?: number; warning?: string } {
  const text = caption.caption.trim();
  if (!text) return {};

  if (
    caption.start < 1 ||
    caption.end < caption.start ||
    caption.end > records.length
  ) {
    return {
      warning: `Dropped ungrounded Gemini action "${truncate(text, 80)}" with frame range ${caption.start}-${caption.end}.`,
    };
  }

  const supportingRecords = records.slice(caption.start - 1, caption.end);
  if (
    requiresMouseClickEvidence(text) &&
    !hasMouseClickEvidence(supportingRecords)
  ) {
    return {
      warning: `Dropped Gemini click action "${truncate(text, 80)}" without mouse click evidence.`,
    };
  }

  const assignmentIndex = caption.end - 1;
  return {
    assignmentIndex,
    action: {
      start: caption.start,
      end: caption.end,
      caption: text,
    },
  };
}

function requiresMouseClickEvidence(caption: string): boolean {
  return /\b(?:clicked|double-clicked|right-clicked)\b/i.test(caption);
}

function hasMouseClickEvidence(records: CaptureRecord[]): boolean {
  return records.some((record) =>
    captureTriggers(record).some(triggerHasMouseClickEvidence),
  );
}

function triggerHasMouseClickEvidence(trigger: CaptureTrigger): boolean {
  if (trigger.type === 'input.burst') {
    return trigger.burst.eventTypes.some(isMouseClickEventType);
  }

  return isMouseClickEventType(trigger.type);
}

function isMouseClickEventType(type: CaptureTrigger['type']): boolean {
  return type === 'mouse.click' || type === 'mouse.context_menu';
}

function firstNonEmpty(
  ...values: Array<string | undefined>
): string | undefined {
  return values
    .find((value) => value !== undefined && value.trim() !== '')
    ?.trim();
}

function normalizeGoogleModelName(model: string): string {
  return model.startsWith('gemini/') ? model.slice('gemini/'.length) : model;
}
