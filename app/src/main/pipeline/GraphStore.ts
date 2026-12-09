/**
 * The operations/actions graph and the pipeline's place in the capture stream,
 * in SQLite (reflection kept graph.json + pipeline-state.json). Same method
 * shapes as reflection's GraphStore so PipelineService ports unchanged; writes
 * go straight to the DB, so `save()` has nothing left to do.
 */
import * as activity from '../db/activity';
import type { Observation } from './observations';

export type EntityType = 'operation' | 'action';

export interface GraphEntity {
  id: number;
  type: EntityType;
  text: string;
  /** Naive local time — "2026-08-17 20:31:24.057000". */
  timestamp_start: string;
  timestamp_end: string | null;
  metadata?: Record<string, unknown>;
}

export type RelationSubtype = 'follows' | 'co_occurs' | 'overlaps';

const CURSOR_KEY = 'capture_cursor';

function toEntity(type: EntityType, row: activity.EntityRow): GraphEntity {
  return {
    id: row.id,
    type,
    text: row.text,
    timestamp_start: row.ts_start,
    timestamp_end: row.ts_end,
    metadata: row.metadata_json
      ? (JSON.parse(row.metadata_json) as Record<string, unknown>)
      : undefined,
  };
}

export class GraphStore {
  constructor(private readonly model: () => string) {}

  operationCount(): number {
    return activity.countOperations();
  }

  ungroupedCount(): number {
    return activity.countOperations(true);
  }

  actionCount(): number {
    return activity.countActions();
  }

  captureCursor(): string | undefined {
    return activity.getPipelineState(CURSOR_KEY);
  }

  setCaptureCursor(captureId: string): void {
    activity.setPipelineState(CURSOR_KEY, captureId);
  }

  observationCount(): number {
    return activity.countObservationWindows();
  }

  hasExtracted(observationId: string): boolean {
    return activity.observationWindowExists(observationId);
  }

  /** Operations not yet part of any action, oldest first. */
  ungrouped(): GraphEntity[] {
    return activity
      .ungroupedOperations()
      .map((row) => toEntity('operation', row));
  }

  /** Newest actions first, as the action builder's chaining context. */
  recentActions(limit: number): GraphEntity[] {
    return activity.recentActions(limit).map((row) => toEntity('action', row));
  }

  createOperation(
    text: string,
    timestamp: string,
    metadata: Record<string, unknown> & { observation_id: string },
  ): GraphEntity {
    const id = activity.insertOperation({
      observationWindowId: metadata.observation_id,
      ts: timestamp,
      text,
      metadata,
      model: this.model(),
    });
    return {
      id,
      type: 'operation',
      text,
      timestamp_start: timestamp,
      timestamp_end: null,
      metadata,
    };
  }

  createAction(input: {
    text: string;
    timestampStart: string;
    timestampEnd: string | null;
    operationIds: number[];
    metadata: Record<string, unknown>;
  }): GraphEntity {
    const id = activity.insertAction({
      tsStart: input.timestampStart,
      tsEnd: input.timestampEnd,
      text: input.text,
      metadata: input.metadata,
      operationIds: input.operationIds,
      model: this.model(),
    });
    return {
      id,
      type: 'action',
      text: input.text,
      timestamp_start: input.timestampStart,
      timestamp_end: input.timestampEnd,
      metadata: input.metadata,
    };
  }

  addRelation(
    sourceId: number,
    targetId: number,
    relationType: 'temporal',
    subtype: RelationSubtype,
  ): void {
    activity.insertActionRelation(sourceId, targetId, relationType, subtype);
  }

  /** Records the window as extracted (with what stage 1 read), or as given up on. */
  markExtracted(observation: Observation | string): void {
    if (typeof observation === 'string') {
      activity.insertObservationWindow({ id: observation, status: 'gave_up' });
      return;
    }
    activity.insertObservationWindow({
      id: observation.id,
      startTs: new Date(observation.startTs * 1000).toISOString(),
      endTs: new Date(observation.endTs * 1000).toISOString(),
      app: observation.appName,
      windowTitle: observation.windowTitle,
      captureIds: observation.captureIds,
      summary: observation.summary,
      transcription: observation.transcription,
      status: 'extracted',
    });
  }

  /** Writes are immediate; kept so the ported service reads the same. */
  async save(): Promise<void> {}
}
