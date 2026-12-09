import { Type, type Schema } from '@google/genai';

export interface GeminiActionCaption {
  start: number;
  end: number;
  caption: string;
}

export type GeminiTreeUpdateKind = 'full_tree' | 'small_update' | 'same_tree';

export interface GeminiUiTreeNode {
  ui_element: string;
  content: string;
  is_user_focused: boolean;
  children?: GeminiUiTreeNode[];
}

export interface GeminiTreeUpdate {
  frame: number;
  kind: GeminiTreeUpdateKind;
  reason: string;
  tree?: GeminiUiTreeNode[];
}

export interface GeminiEnrichmentResponse {
  actions: GeminiActionCaption[];
  dense_caption: string;
  tree_updates: GeminiTreeUpdate[];
}

// A leaf node (no `children`). The Gemini `Schema` type can't be self-recursive,
// so the parent node schema below embeds this as its one level of `children`.
const UI_TREE_LEAF_NODE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    ui_element: {
      type: Type.STRING,
      description: 'Short stable UI element name.',
    },
    content: {
      type: Type.STRING,
      description:
        'Markdown transcription of visible text or content for this element.',
    },
    is_user_focused: {
      type: Type.BOOLEAN,
      description: 'Whether this element is the user-focused element.',
    },
  },
  propertyOrdering: ['ui_element', 'content', 'is_user_focused'],
  required: ['ui_element', 'content', 'is_user_focused'],
} satisfies Schema;

const UI_TREE_NODE_SCHEMA: Schema = {
  ...UI_TREE_LEAF_NODE_SCHEMA,
  properties: {
    ...UI_TREE_LEAF_NODE_SCHEMA.properties,
    children: {
      type: Type.ARRAY,
      items: UI_TREE_LEAF_NODE_SCHEMA,
    },
  },
  propertyOrdering: [...UI_TREE_LEAF_NODE_SCHEMA.propertyOrdering, 'children'],
};

export const DENSE_IMAGE_CAPTION_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    actions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          start: {
            type: Type.INTEGER,
            description:
              '1-based first evidence index that supports this action. In chunk mode this is a Frame index.',
          },
          end: {
            type: Type.INTEGER,
            description:
              '1-based last evidence index that supports this action. In chunk mode this is a Frame index.',
          },
          caption: {
            type: Type.STRING,
            description:
              'Past-tense action label grounded in the cited Observer input burst range.',
          },
        },
        propertyOrdering: ['start', 'end', 'caption'],
        required: ['start', 'end', 'caption'],
      },
    },
    dense_caption: {
      type: Type.STRING,
      description:
        'Concise, information-rich textual content visible in the screenshot.',
    },
    tree_updates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          frame: {
            type: Type.INTEGER,
            description: '1-based frame index for this semantic tree update.',
          },
          kind: {
            type: Type.STRING,
            enum: ['full_tree', 'small_update', 'same_tree'],
            description: 'One of full_tree, small_update, or same_tree.',
          },
          reason: {
            type: Type.STRING,
            description: 'Short explanation for the selected update kind.',
          },
          tree: {
            type: Type.ARRAY,
            items: UI_TREE_NODE_SCHEMA,
          },
        },
        propertyOrdering: ['frame', 'kind', 'reason', 'tree'],
        required: ['frame', 'kind', 'reason'],
      },
    },
  },
  propertyOrdering: ['actions', 'dense_caption', 'tree_updates'],
  required: ['actions', 'dense_caption', 'tree_updates'],
};

// The response shape (field presence, types, tree-node structure, and the `kind`
// enum) is enforced by `DENSE_IMAGE_CAPTION_SCHEMA` via constrained decoding, so
// we only guard the two things the schema can't: a truncated/blocked response
// that yields unparseable JSON (JSON.parse throws), and a top-level shape sanity
// check before we trust the cast.
export function parseGeminiEnrichmentResponse(
  text: string,
): GeminiEnrichmentResponse {
  const parsed = JSON.parse(
    extractJsonObject(text),
  ) as Partial<GeminiEnrichmentResponse>;
  if (
    !Array.isArray(parsed.actions) ||
    typeof parsed.dense_caption !== 'string' ||
    !Array.isArray(parsed.tree_updates)
  ) {
    throw new Error(
      'Gemini response did not match the expected enrichment schema',
    );
  }
  return parsed as GeminiEnrichmentResponse;
}

function extractJsonObject(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) return trimmed;

  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fenced?.[1]) return fenced[1].trim();

  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}
