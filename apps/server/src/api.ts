/** /api/* — the dashboard's JSON API. Behind Cloudflare Access; the Access JWT is verified again here (fail closed). */
import { budgetState, sortHealth, sortStored } from './ai';
import { computeAggregatesForDay, runCanary } from './daily';
import { forget, normalizeForget } from './deletion';
import type { Env } from './env';
import { createExperiment } from './experiments';
import { exportCsv, exportJson } from './export';
import { getIdentity } from './identity';
import { applyRulesAndLists, importList, isCategory, normalizeTagTarget, renameTopic, setUserTag, writeLabels, type TargetType } from './labels';
import { resolveWeek } from './mcp-tools';
import { computeWeek } from './panels';
import { search } from './queries';
import { loadSettings, saveSettings } from './settings';
import { chatService } from './sort';
import { addDays, localDay, parseInstant } from './time';
import { createMachineToken, createPairingCode, listMachineTokens, revokeMachineToken } from './tokens';
import { errorJson, json, notFound } from './util';
import { getStoredSummary, runWeeklySummary } from './weekly';
import { setWorth } from './worth';
import { dropBackupsAfterForget, runBackup } from './backup';

/** State-changing calls must be same-origin JSON: blocks CSRF through the Access cookie. */
export function sameOriginJson(request: Request, origin: string): boolean {
  if (request.method === 'GET' || request.method === 'HEAD') return true;
  const o = request.headers.get('Origin');
  const type = request.headers.get('Content-Type') ?? '';
  return o === origin && type.startsWith('application/json');
}

async function body<T = Record<string, unknown>>(request: Request): Promise<T> {
  try {
    const b = await request.json();
    return (typeof b === 'object' && b !== null ? b : {}) as T;
  } catch {
    return {} as T;
  }
}

export async function healthData(env: Env, now = Date.now()) {
  const db = env.DB;
  const settings = await loadSettings(db);
  const since = now - 14 * 86_400_000;
  const [devices, errors, labelStates, alerts, canary, jobs] = await db.batch([
    db.prepare(
      `SELECT d.device_id, d.source, d.collector_version, d.tz, d.first_seen_at, d.last_seen_at, t.name AS token_name, t.revoked_at
       FROM device d LEFT JOIN machine_token t ON t.id = d.token_id ORDER BY d.last_seen_at DESC`
    ),
    db.prepare(`SELECT reason, sum(count) AS count, max(at) AS last_at FROM ingest_error WHERE at > ? GROUP BY reason ORDER BY count DESC`).bind(now - 7 * 86_400_000),
    db.prepare(`SELECT target_type, state, count(*) AS n FROM label GROUP BY target_type, state`),
    db.prepare(`SELECT * FROM canary_alert WHERE resolved_at IS NULL OR created_at > ? ORDER BY created_at DESC LIMIT 50`).bind(since),
    db.prepare(`SELECT * FROM canary_daily WHERE day >= ? ORDER BY platform, day`).bind(addDays(localDay(now, settings.home_tz), -15)),
    db.prepare(`SELECT job, period, started_at, finished_at, result FROM job_run ORDER BY started_at DESC LIMIT 15`),
  ]);
  return {
    now,
    devices: devices!.results,
    ingest_errors: errors!.results,
    labels: labelStates!.results,
    canary_alerts: alerts!.results,
    canary_days: canary!.results,
    jobs: jobs!.results,
    budget: await budgetState(db, settings, now),
    // The weekly note needs the user's own key; sorting does not.
    ai_configured: settings.ai.enabled && (!!env.ANTHROPIC_API_KEY || !!chatService(env, settings)),
    ...(await sortHealth(env, settings, now)),
  };
}

export async function handleApi(request: Request, env: Env, path: string, ctx?: ExecutionContext): Promise<Response> {
  const identity = await getIdentity(request, env);
  if (!identity) return errorJson('unauthenticated', 403);
  const origin = env.PUBLIC_ORIGIN.replace(/\/$/, '');
  if (!sameOriginJson(request, origin)) return errorJson('bad_origin_or_content_type', 403);
  const db = env.DB;
  const url = new URL(request.url);
  const m = request.method;

  // ---------------------------------------------------------------- tokens, pairing, grants
  if (path === '/api/tokens' && m === 'GET') return json(await listMachineTokens(env));
  if (path === '/api/tokens' && m === 'POST') {
    // Send-only tokens (devices, Quiet Feed, scripts). There are no read tokens: reading is OAuth only.
    const b = await body<{ name?: string }>(request);
    if (!b.name || typeof b.name !== 'string') return errorJson('name_required', 400);
    return json(await createMachineToken(env, b.name.slice(0, 80), 'ingest'), 201);
  }
  const tokenMatch = /^\/api\/tokens\/([0-9a-f-]{36})$/.exec(path);
  if (tokenMatch && m === 'DELETE') return json({ revoked: await revokeMachineToken(env, tokenMatch[1]!) });

  if (path === '/api/pairing-codes' && m === 'POST') {
    const b = await body<{ device_name?: string }>(request);
    if (!b.device_name || typeof b.device_name !== 'string') return errorJson('device_name_required', 400);
    return json(await createPairingCode(env, b.device_name.slice(0, 80)), 201);
  }

  if (path === '/api/grants' && m === 'GET') return json(await env.OAUTH_PROVIDER.listUserGrants(identity.email));
  const grantMatch = /^\/api\/grants\/([^/]+)$/.exec(path);
  if (grantMatch && m === 'DELETE') {
    await env.OAUTH_PROVIDER.revokeGrant(decodeURIComponent(grantMatch[1]!), identity.email);
    return json({ revoked: true });
  }

  if (path === '/api/test-email' && m === 'POST') {
    try {
      const result = await env.EMAIL.send({
        from: { name: 'Rot Report', email: env.EMAIL_FROM },
        to: env.EMAIL_TO,
        subject: 'Rot Report: test email',
        text: `This is a test of the weekly email.\n\nOpen your dashboard: ${origin}/app`,
        html: `<p>This is a test of the weekly email.</p><p><a href="${origin}/app">Open your dashboard</a></p>`,
      });
      return json({ sent: true, messageId: result.messageId });
    } catch (e) {
      return json({ sent: false, error: e instanceof Error ? e.message : String(e) }, 502);
    }
  }

  // ---------------------------------------------------------------- settings, tags, labels
  if (path === '/api/settings' && m === 'GET') return json(await loadSettings(db));
  if (path === '/api/settings' && m === 'PUT') {
    const incoming = await body<{ version?: unknown }>(request);
    // A page saves the whole document it loaded. If the stored one has moved on since (another tab, or a Forget that
    // also stopped recording a site), saving would quietly undo that change: refuse and ask for a reload instead.
    if (typeof incoming.version === 'number' && incoming.version !== (await loadSettings(db)).version)
      return errorJson('changed_elsewhere', 409, 'Settings were changed somewhere else since this page loaded. Reload the page, then make this change again.');
    const saved = await saveSettings(db, incoming);
    await applyRulesAndLists(db, saved);
    return json(saved);
  }
  if (path === '/api/topics/rename' && m === 'POST') {
    const b = await body<{ from?: unknown; to?: unknown }>(request);
    const r = await renameTopic(db, b.from, b.to);
    if (!r.ok) return errorJson('invalid_topic', 400, r.message);
    await applyRulesAndLists(db, await loadSettings(db));
    return json(r);
  }
  if (path === '/api/tags' && m === 'POST') {
    const b = await body<{ target_type?: unknown; target?: unknown; valued?: unknown }>(request);
    const t = normalizeTagTarget(b.target_type, b.target);
    if (!t || !(b.valued === true || b.valued === false || b.valued === null)) return errorJson('invalid_tag', 400);
    await setUserTag(db, t.target_type, t.target, b.valued as boolean | null);
    return json({ ok: true });
  }
  if (path === '/api/labels' && m === 'POST') {
    const b = await body<{ target_type?: string; target?: string; category?: unknown; topics?: unknown; valued?: unknown }>(request);
    const types: TargetType[] = ['domain', 'account', 'url', 'item'];
    if (!types.includes(b.target_type as TargetType) || typeof b.target !== 'string' || !b.target || b.target.length > 4096) return errorJson('invalid_target', 400);
    const fields: Record<string, unknown> = {};
    if ('category' in b) {
      if (b.category !== null && !isCategory(b.category)) return errorJson('invalid_category', 400);
      fields.category = b.category;
    }
    if ('topics' in b) {
      if (b.topics !== null && !(Array.isArray(b.topics) && b.topics.every((t) => typeof t === 'string'))) return errorJson('invalid_topics', 400);
      fields.topics = b.topics === null ? null : (b.topics as string[]).map((t) => t.toLowerCase().trim()).filter(Boolean).slice(0, 10);
    }
    if ('valued' in b) {
      if (!(b.valued === true || b.valued === false || b.valued === null)) return errorJson('invalid_valued', 400);
      fields.valued = b.valued;
    }
    await writeLabels(db, b.target_type as TargetType, [{ target: b.target, fields }], 'user');
    return json({ ok: true });
  }

  // ---------------------------------------------------------------- worth it
  if (path === '/api/worth' && m === 'POST') {
    const b = await body(request);
    if (!(await setWorth(db, { target_type: b.target_type, target: b.target, worth: b.worth, week: b.week })))
      return errorJson('invalid_answer', 400, 'That answer could not be saved: the page or post is no longer in your records. Reload the page.');
    return json({ ok: true });
  }

  if (path === '/api/experiments' && m === 'POST') {
    const r = await createExperiment(db, await loadSettings(db), await body(request));
    if (!r.ok) return json({ error: 'invalid_experiment', description: r.message, field: r.field }, 400);
    return json({ ok: true }, 201);
  }
  const exp = /^\/api\/experiments\/([0-9a-f-]{36})$/.exec(path);
  if (exp && m === 'DELETE') {
    await db.prepare('DELETE FROM experiment WHERE id = ?').bind(exp[1]).run();
    return json({ ok: true });
  }

  // ---------------------------------------------------------------- reading
  if (path === '/api/week' && m === 'GET') {
    const s = await loadSettings(db);
    try {
      const ws = resolveWeek(s, url.searchParams.get('week') ?? undefined, 'current');
      const panels = await computeWeek(db, s, ws);
      const stored = await getStoredSummary(db, ws);
      return json({ panels, narrative: stored?.narrative ?? null, question: stored?.question ?? null, note: stored?.narrative_note ?? null });
    } catch (e) {
      return errorJson('invalid_week', 400, e instanceof Error ? e.message : undefined);
    }
  }
  if (path === '/api/search' && m === 'GET') {
    const s = await loadSettings(db);
    const get = (k: string) => url.searchParams.get(k)?.slice(0, 200) || undefined;
    // Pages by the words in their title or excerpt; posts by site, category, topic, account and time (their text is never stored).
    return json(
      await search(db, {
        query: get('q'),
        since: get('since') ? parseInstant(get('since'), s.home_tz) : null,
        until: get('until') ? parseInstant(get('until'), s.home_tz, true) : null,
        platform: get('platform'),
        kind: get('kind'),
        category: get('category'),
        topic: get('topic'),
        account: get('account'),
        limit: Number(get('limit')) || 20,
        cursor: get('cursor'),
      })
    );
  }
  if (path === '/api/health' && m === 'GET') return json(await healthData(env));
  if (path === '/api/export' && m === 'GET') {
    const format = url.searchParams.get('format') ?? 'json';
    if (format === 'json') return exportJson(db, ctx);
    if (format === 'csv') return exportCsv(db, url.searchParams.get('table') ?? 'visits');
    return errorJson('unknown_format', 400, 'json or csv');
  }

  // ---------------------------------------------------------------- deletion
  if (path === '/api/forget' && m === 'POST') {
    const b = await body<{ target_type?: unknown; target?: unknown; confirm?: unknown; stop_recording?: unknown }>(request);
    const t = normalizeForget(b.target_type, b.target);
    if (!t) return errorJson('invalid_target', 400);
    if (t.target_type === 'all' && b.confirm !== 'forget everything') return errorJson('confirmation_required', 400, 'Send confirm: "forget everything".');
    // Forgetting a site asks every time whether to stop recording it too: never assumed either way.
    if (t.target_type === 'domain' && typeof b.stop_recording !== 'boolean')
      return errorJson('choice_required', 400, 'Send stop_recording: true (also exclude the site from now on) or false (past only).');
    const result = await forget(db, t.target_type, t.target);
    // Backups are full copies. The old ones are deleted before this request answers, so "forgotten" is true of them
    // too; the fresh one is written afterwards (and by the next hourly run if that is cut short).
    await dropBackupsAfterForget(env);
    const fresh = runBackup(env).catch((err) => console.error('backup refresh after forget failed', err));
    if (ctx) ctx.waitUntil(fresh);
    else await fresh;
    if (t.target_type === 'domain' && b.stop_recording === true) {
      const s = await loadSettings(db);
      await saveSettings(db, {
        ...s,
        exclusions: {
          extra_hosts: [...new Set([...s.exclusions.extra_hosts, t.target])],
          allowed_hosts: s.exclusions.allowed_hosts.filter((h) => h !== t.target),
        },
      });
      return json({ ...result, excluded: true });
    }
    return json({ ...result, excluded: false });
  }

  // Deletes the post text saved by earlier versions. Asked for by name, like "forget everything".
  // ---------------------------------------------------------------- lists + jobs
  if (path === '/api/lists/import' && m === 'POST') {
    const b = await body<{ csv?: unknown; source?: unknown }>(request);
    if (typeof b.csv !== 'string' || !b.csv.trim()) return errorJson('csv_required', 400);
    const n = await importList(db, b.csv, typeof b.source === 'string' && b.source.trim() ? b.source : 'import');
    await applyRulesAndLists(db, await loadSettings(db));
    return json({ imported: n });
  }
  const job = /^\/api\/jobs\/([a-z-]+)$/.exec(path);
  if (job && m === 'POST') {
    const s = await loadSettings(db);
    const now = Date.now();
    switch (job[1]) {
      case 'sort':
        // Rules first, as the 15-minute job does, so a switched-off category holds for a site seen a minute ago.
        await applyRulesAndLists(db, s);
        return json(await sortStored(env, s, { now, all: true })); // the button also takes pages set aside for a later try
      case 'daily': {
        const day = addDays(localDay(now, s.home_tz), -1);
        await computeAggregatesForDay(db, s, day, now);
        return json({ day, canary: await runCanary(env, s, day, now) });
      }
      case 'weekly':
        return json(await runWeeklySummary(env, s, { now, force: true }));
      case 'rules':
        return json({ updated: await applyRulesAndLists(db, s) });
      case 'backup':
        return json(await runBackup(env, now));
    }
  }
  return notFound();
}
