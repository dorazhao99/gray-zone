// Runs accepted GUI tasks on the local Mac with Claude computer use
// (Messages API + computer_toolset_20260801). We own the loop so every step is
// logged and can be aborted.
import type Anthropic from '@anthropic-ai/sdk';
import { nativeImage } from 'electron';
import { getConfig } from '../config';
import { FALLBACK_BETA, anthropic, text } from '../llm/client';
import { computerUsePrompt } from '../llm/prompts';
import { captureScreen, type Capture } from '../observer/capture';
import type { Proposal } from '../../shared/types';
import { CliclickDriver, type InputDriver } from './inputDriver';
import type { ExecutionResult, Executor, OnEvent } from './types';

type Block = Anthropic.Beta.BetaContentBlockParam;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;

/** Screenshot long edge sent to the model (1080p is a good cost/accuracy balance). */
const SCREENSHOT_EDGE = 1920;

export class ComputerUseExecutor implements Executor {
  constructor(private input: InputDriver = new CliclickDriver()) {}

  async run(
    p: Proposal,
    onEvent: OnEvent,
    signal: AbortSignal,
  ): Promise<ExecutionResult> {
    const c = getConfig();
    let shot = await captureScreen({ maxEdge: SCREENSHOT_EDGE });
    const messages: Anthropic.Beta.BetaMessageParam[] = [
      {
        role: 'user',
        content: [
          text(`Task (approved by the user):\n${p.taskPrompt}`),
          text(`Current screen (${shot.width}x${shot.height}):`),
          png(shot.png),
        ],
      },
    ];

    for (let step = 0; step < c.executor.computerUseMaxSteps; step++) {
      if (signal.aborted)
        return { status: 'aborted', summary: `aborted at step ${step}` };

      const resp = await anthropic().beta.messages.create(
        {
          model: c.models.computerUse,
          max_tokens: 16000,
          betas: [FALLBACK_BETA],
          fallbacks: 'default',
          thinking: { type: 'adaptive' },
          output_config: { effort: 'medium' },
          system: computerUsePrompt.system,
          tools: [{ type: 'computer_toolset_20260801' }],
          messages,
        },
        { signal },
      );
      onEvent({
        step,
        stop_reason: resp.stop_reason,
        content: redactImages(resp.content),
        usage: resp.usage,
      });
      messages.push({ role: 'assistant', content: resp.content as Block[] });

      if (resp.stop_reason === 'refusal') {
        return {
          status: 'failed',
          summary: `refused: ${resp.stop_details?.category ?? ''}`,
        };
      }
      const calls = resp.content.filter(
        (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use',
      );
      if (!calls.length) {
        const final = resp.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('\n');
        return { status: 'succeeded', summary: final || null };
      }

      // Execute every member call in order; return all results in one user turn.
      const results: ToolResult[] = [];
      for (const call of calls) {
        try {
          const out = await this.dispatch(call, shot);
          if (out.shot) shot = out.shot;
          results.push({
            type: 'tool_result',
            tool_use_id: call.id,
            toolset_name: 'computer',
            content: out.content,
          });
        } catch (err) {
          results.push({
            type: 'tool_result',
            tool_use_id: call.id,
            toolset_name: 'computer',
            is_error: true,
            content: String(err),
          });
        }
      }
      onEvent({
        step,
        toolResults: results.map((r) => ({
          id: r.tool_use_id,
          is_error: r.is_error ?? false,
        })),
      });
      messages.push({ role: 'user', content: results });
    }
    return {
      status: 'failed',
      summary: `hit max steps (${c.executor.computerUseMaxSteps})`,
    };
  }

  /** Map a toolset member call to input actions. Coordinates arrive in screenshot px. */
  private async dispatch(
    call: Anthropic.Beta.BetaToolUseBlock,
    shot: Capture,
  ): Promise<{ content: ToolResult['content']; shot?: Capture }> {
    const i = call.input as Record<string, any>;
    const toPt = (xy: number[] | null | undefined): [number, number] | null =>
      xy ? [xy[0] * shot.pxToPoints, xy[1] * shot.pxToPoints] : null;
    const at = async () =>
      toPt(i.coordinate) ?? (await this.input.cursorPosition());
    // TODO(research): safety rules here (e.g. block typing into password
    // fields, confirm before submitting forms) and per-step user confirmation.
    // TODO: click members may carry `text` = modifier keys to hold during the
    // click (e.g. "cmd"); not implemented by the cliclick driver yet.
    const withModifier = (fn: () => Promise<void>) => fn();

    switch (call.name) {
      case 'screenshot': {
        const s = await captureScreen({ maxEdge: SCREENSHOT_EDGE });
        return { content: [png(s.png)], shot: s };
      }
      case 'zoom': {
        const [x1, y1, x2, y2] = i.region as number[];
        // Capture at native resolution and crop the requested region.
        const full = await captureScreen({ maxEdge: 10_000 });
        const k = full.width / shot.width;
        const img = nativeImage.createFromBuffer(full.png).crop({
          x: Math.round(x1 * k),
          y: Math.round(y1 * k),
          width: Math.round((x2 - x1) * k),
          height: Math.round((y2 - y1) * k),
        });
        const { width } = img.getSize();
        const out =
          width > SCREENSHOT_EDGE
            ? img.resize({ width: SCREENSHOT_EDGE })
            : img;
        return { content: [png(out.toPNG())] };
      }
      case 'left_click': {
        const [x, y] = await at();
        await withModifier(() => this.input.click(x, y, 'left', 1));
        break;
      }
      case 'double_click': {
        const [x, y] = await at();
        await withModifier(() => this.input.click(x, y, 'left', 2));
        break;
      }
      case 'triple_click': {
        const [x, y] = await at();
        await withModifier(() => this.input.click(x, y, 'left', 3));
        break;
      }
      case 'right_click': {
        const [x, y] = await at();
        await this.input.click(x, y, 'right');
        break;
      }
      case 'middle_click': {
        const [x, y] = await at();
        await this.input.click(x, y, 'middle');
        break;
      }
      case 'mouse_move': {
        const [x, y] = toPt(i.coordinate)!;
        await this.input.move(x, y);
        break;
      }
      case 'left_mouse_down': {
        const [x, y] = await at();
        await this.input.mouseDown(x, y);
        break;
      }
      case 'left_mouse_up': {
        const [x, y] = await at();
        await this.input.mouseUp(x, y);
        break;
      }
      case 'left_click_drag':
        await this.input.drag(toPt(i.start_coordinate)!, toPt(i.coordinate)!);
        break;
      case 'type':
        await this.input.type(i.text);
        break;
      case 'key':
        await this.input.key(i.text, i.repeat ?? 1);
        break;
      case 'hold_key':
        await this.input.holdKey(i.text, i.duration);
        break;
      case 'scroll': {
        const [x, y] = await at();
        await this.input.scroll(x, y, i.scroll_direction, i.scroll_amount);
        break;
      }
      case 'wait':
        await new Promise((r) => setTimeout(r, i.duration * 1000));
        break;
      case 'cursor_position': {
        const [x, y] = await this.input.cursorPosition();
        return {
          content: `${Math.round(x / shot.pxToPoints)},${Math.round(y / shot.pxToPoints)}`,
        };
      }
      default:
        throw new Error(`unsupported computer action: ${call.name}`);
    }
    return { content: 'OK' };
  }
}

const png = (buf: Buffer): Anthropic.Beta.BetaImageBlockParam => ({
  type: 'image',
  source: {
    type: 'base64',
    media_type: 'image/png',
    data: buf.toString('base64'),
  },
});

/** Keep event logs small: drop image payloads. */
function redactImages(content: unknown): unknown {
  return JSON.parse(
    JSON.stringify(content, (k, v) =>
      k === 'data' && typeof v === 'string' && v.length > 1000 ? '<image>' : v,
    ),
  );
}
