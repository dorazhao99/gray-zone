// iMessage history. Not implemented yet: onboarding lists it as "coming soon".
// TODO(imessage): read ~/Library/Messages/chat.db read-only (needs Full Disk
// Access for the app): message.date (ns since 2001-01-01), handle.id,
// chat.display_name, message.text / attributedBody.
import os from 'node:os';
import path from 'node:path';
import type { HistoryItem, HistorySource, TimeRange } from './types';

export const IMESSAGE_DB = path.join(
  os.homedir(),
  'Library',
  'Messages',
  'chat.db',
);

export class IMessageSource implements HistorySource {
  id: string;
  constructor(private dbPath = IMESSAGE_DB) {
    this.id = `imessage:${dbPath}`;
  }

  // eslint-disable-next-line require-yield
  async *listItems(_range?: TimeRange): AsyncIterable<HistoryItem> {
    return;
  }
}
