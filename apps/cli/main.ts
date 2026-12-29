import { cliCommands, helpFor } from '../../packages/contracts/cli.ts';
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve, dirname, basename, extname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { storageLocation } from '../../packages/kernel/storage.ts';
import { version } from '../../packages/contracts/version.ts';
import { buildInfo } from '../../packages/contracts/build.ts';
import { localUpdateStatus } from '../../packages/kernel/cli-updates.ts';

const help = `Echo Companion ${version}

  echo-companion doctor
  echo-companion companions
  echo-companion tasks
  echo-companion task status TYPE ID [--request-id ID]
  echo-companion task run TYPE ID [--request-id ID] [--wait]
  echo-companion chat --companion ID "Message" [--no-wait]
  echo-companion chat --conversation ID "Message" [--no-wait]
  echo-companion chat-status REQUEST_ID
  echo-companion status | logs | plugins | models | mcp
  echo-companion app start | stop | restart | cancel
  echo-companion jobs list | show ID | watch ID | pause ID | resume ID | cancel ID
  ${helpFor('').replaceAll('\n', '\n  ')}
  echo-companion update check | stage [PATH] | apply | status | rollback
  echo-companion commands | command ID --input FILE | request status ID
  echo-companion app serve

Options: --json, --data-dir PATH, --wait-seconds SECONDS, --help
External apps: set ECHO_CLI_KEY, use --client to require application access.
Chat waits by default. Task --wait uses the task provider's execution receipt.
`;

const {
  values: options,
  positionals: [command, ...args],
} = parseArgs({
  allowPositionals: true,
  options: {
    revision: { type: 'string' },
    limit: { type: 'string' },
    offset: { type: 'string' },
    archived: { type: 'boolean' },
    confirm: { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
    json: { type: 'boolean' },
    client: { type: 'boolean' },
    version: { type: 'boolean', short: 'v' },
    'data-dir': { type: 'string' },
    'request-id': { type: 'string' },
    companion: { type: 'string' },
    role: { type: 'string' },
    conversation: { type: 'string' },
    wait: { type: 'boolean' },
    'no-wait': { type: 'boolean' },
    'wait-seconds': { type: 'string' },
    input: { type: 'string' },
    vault: { type: 'string', multiple: true },
    folder: { type: 'string' },
    strategy: { type: 'string' },
    reparse: { type: 'boolean' },
    app: { type: 'string' },
    'stream-json': { type: 'boolean' },
    'run-id': { type: 'string' },
    attach: { type: 'string', multiple: true },
  },
});
type Result = {
  result?: Record<string, unknown>;
  state?: string;
  error?: string;
  text?: string;
  requestId?: string;
  runId?: string;
};
let submitted: string | undefined;

async function run() {
  if (options.version) return options.json ? { version } : version;
  if (options.help || !command) {
    const body =
      ((command && helpFor([command, ...args].join(' '))) || help) +
      '\nOptions: --json, --data-dir PATH, --help';
    return options.json ? { help: body } : body;
  }
  if (command === 'chat' && options.companion && options.role && options.companion !== options.role)
    throw Error('Specify one companion for this message.');
  const clientKey=process.env.DSH_ECHO_CLI_KEY??process.env.ECHO_CLI_KEY;
  const clientUrl=process.env.DSH_ECHO_CLI_URL??process.env.ECHO_CLI_URL;
  const external = options.client || clientKey !== undefined || clientUrl !== undefined;
  if(external && !/^ec_[\w-]{43}$/.test(clientKey??''))throw Error('需要有效的 ECHO_CLI_KEY，未使用本机用户权限。');
  if(external && command==='app')throw Error('应用管理仅限本机用户。');
  const anchor = resolve(
    options['data-dir'] ??
      process.env.ECHO_DATA_DIR ??
      join(process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share'), 'Echo'),
  );
  const directory = external && clientUrl ? '' : await storageLocation(anchor);
  if (command === 'app' && args[0] === 'serve') {
    process.env.ECHO_DATA_DIR = anchor;
    const server = new URL(
      import.meta.url.endsWith('.mjs') ? './server.mjs' : '../server/main.ts',
      import.meta.url,
    );
    await import(server.href);
    return { state: 'running' };
  }
  const executable =
    options.app ??
    [
      ...['Echo.exe', 'echo-desktop.exe'].map((name) =>
        join(dirname(process.execPath), '..', name),
      ),
      ...['Echo Companion', 'Echo Agent'].flatMap((dir) =>
        ['Echo.exe', 'echo-desktop.exe'].map((name) =>
          join(process.env.LOCALAPPDATA ?? '', 'Programs', dir, name),
        ),
      ),
    ].find(existsSync);
  if (command === 'app' && args[0] === 'start') {
    if (!executable || !existsSync(executable))
      throw Error('Echo desktop executable not found. Pass --app PATH.');
    const child = spawn(executable, [], {
      cwd: dirname(executable),
      env: { ...process.env, ECHO_DATA_DIR: anchor },
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    await new Promise<void>((done, reject) => {
      child.once('spawn', done);
      child.once('error', reject);
    });
    child.unref();
    return { accepted: true, executable, dataDirectory: directory };
  }
  let connection: { url: string; token: string };
  try {
    connection = external
      ? {url: clientUrl ?? JSON.parse(await readFile(join(directory,'cli-endpoint.json'),'utf8')).url,token:clientKey!}
      : JSON.parse(await readFile(join(directory, 'cli-owner.json'), 'utf8'));
    if (
      !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(connection.url) ||
      typeof connection.token !== 'string' ||
      !connection.token
    )
      throw new Error();
  } catch {
    if(external)throw Error('无法连接本机 Echo。请确认应用已启动。');
    if (command === 'update' && args[0] === 'status') return localUpdateStatus(executable);
    if (['doctor', 'status'].includes(command))
      return {
        cli: buildInfo,
        backend: 'stopped',
        dataDirectory: directory,
        installation: executable ?? null,
        dataExists: existsSync(join(directory, 'echo.sqlite')),
      };
    throw new Error(
      'Echo Companion is not running at this data directory. Start the app or check --data-dir.',
    );
  }
  const rpc = async (method: string, params: object = {}) => {
    let response: Response;
    try {
      response = await fetch(connection.url + '/cli', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(
          method === 'operation' && command === 'backup'
            ? 3600000
            : method === 'update.stage'
              ? waitSeconds * 1000
              : 30000,
        ),
        headers: {
          Authorization: 'Bearer ' + connection.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
    } catch {
      if(external)throw Error('应用无法连接本机 Echo。请检查工作端的网络访问权限。');
      if (method === 'update.status') return localUpdateStatus(executable);
      if (['doctor', 'status'].includes(command))
        return {
          cli: buildInfo,
          backend: 'unreachable',
          dataDirectory: directory,
          installation: executable ?? null,
        };
      throw new Error('Could not reach the local Echo Companion backend.');
    }
    if(response.status===401)throw Error('应用密钥无效或已撤销。请检查 Echo 的应用访问设置。');
    const body = await response.json().catch(() => undefined);
    if (body?.error) throw new Error(body.error.message);
    if (!response.ok || body?.jsonrpc !== '2.0')
      throw new Error(
        'Local backend did not accept the CLI request. Check the installed Echo version.',
      );
    return body.result;
  };
  const input = async () =>
    options.input ? JSON.parse(await readFile(resolve(options.input), 'utf8')) : {};
  const waitSeconds = Number(options['wait-seconds'] ?? (command === 'backup' ? 3600 : 300));
  if (!Number.isInteger(waitSeconds) || waitSeconds < 1 || waitSeconds > (command==='backup'?7200:1800))
    throw new Error('--wait-seconds must be between 1 and '+(command==='backup'?7200:1800)+'.');
  const waitFor = async (read: () => Promise<Result>, done: (result: Result) => boolean) => {
    const deadline = Date.now() + waitSeconds * 1000;
    for (;;) {
      const result = await read();
      if (done(result)) return result;
      if (Date.now() >= deadline)
        throw new Error(
          'Stopped waiting. Check the saved request status to see whether it finishes.',
        );
      await sleep(750);
    }
  };
  if (command === 'companions' && args.length === 0) return rpc('roles');
  if (
    ['doctor', 'status', 'roles', 'tasks', 'plugins', 'models', 'mcp', 'commands'].includes(
      command,
    ) &&
    args.length === 0
  )
    return rpc(command);
  if (command === 'logs') return rpc('logs', { runId: options['run-id'] });
  if (command === 'command' && args.length === 1)
    return rpc('command', { id: args[0], input: await input() });
  if (command === 'app') {
    if (args[0] === 'cancel') return rpc('lifecycle.cancel');
    if (['stop', 'restart'].includes(args[0]))
      return rpc('lifecycle.request', { action: args[0], timeoutSeconds: waitSeconds });
  }
  if (command === 'jobs') {
    if (!args.length || args[0] === 'list') return rpc('jobs');
    const find = async () => {
      const row = ((await rpc('jobs')) as any[]).find((j) => j.id === args[1]);
      if (!row) throw Error('Job not found.');
      return row;
    };
    if (args[0] === 'show') return find();
    if (args[0] === 'watch') {
      let previous = '';
      return waitFor(
        async () => {
          const row = await find();
          const serialized = JSON.stringify(row);
          if (serialized !== previous) {
            previous = serialized;
            if (options['stream-json'])
              process.stdout.write(JSON.stringify({ type: 'job', data: row }) + '\n');
            else
              process.stderr.write(
                row.state +
                  (row.completed === undefined ? '' : ` ${row.completed}/${row.total}`) +
                  '\n',
              );
          }
          return row;
        },
        (row) => !['running', 'queued', 'pending', 'pausing'].includes(row.state ?? ''),
      );
    }
    if (['pause', 'resume', 'cancel'].includes(args[0]))
      return rpc('job.control', { id: args[1], action: args[0] });
  }
  if (command === 'update') {
    if (args[0] === 'status') {
      const status = await rpc('update.status');
      if (external || status.backend === 'unavailable') return status;
      return { ...status, maintenance: await rpc('lifecycle.status') };
    }
    if (args[0] === 'apply') {
      const status = await rpc('update.status');
      if (!status.prepared) throw Error('No staged update. Run update stage first.');
      return rpc('lifecycle.request', {
        action: 'update',
        updateId: status.prepared.id,
        timeoutSeconds: waitSeconds,
      });
    }
    if (['check', 'stage', 'rollback'].includes(args[0]))
      return rpc('update.' + args[0], args[0] === 'stage' ? { path: args[1] } : {});
  }
  if (command === 'request' && args[0] === 'status' && args[1])
    return rpc('request.status', { requestId: args[1] });
  const words = [command, ...args];
  const name = Object.keys(cliCommands)
    .sort((a, b) => b.length - a.length)
    .find((n) => n.split(' ').every((w, i) => words[i] === w));
  if (name) {
    const spec = cliCommands[name],
      rest = words.slice(name.split(' ').length);
    const data: Record<string, any> = await input();
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw Error('Expected a JSON object.');
    const flags = Object.entries(options)
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k);
    const accepted = [
      ...(name === 'backup run' ? ['no-wait'] : []),
      'input',
      'json',
      'client',
      'data-dir',
      'wait-seconds',
      'request-id',
      'dry-run',
      'confirm',
      ...(spec.flags ?? []),
    ];
    const invalid = flags.filter((f) => !accepted.includes(f));
    if (invalid.length) throw Error('Unexpected options: ' + invalid.join(', '));
    const positional = spec.args ?? [];
    if (rest.length > positional.length && positional[0] !== 'query')
      throw Error('Unexpected arguments.');
    positional.forEach((field, i) => {
      if (rest[i] !== undefined) data[field] = field === 'query' ? rest.join(' ') : rest[i];
    });
    if (name === 'knowledge pipeline save') {
      const status = await rpc('pipeline.status');
      return rpc('operation', {
        name,
        input: { policy: data, expected: status.fingerprint },
        confirm: options.confirm,
        dryRun: options['dry-run'],
        requestId: options['request-id'] ?? randomUUID(),
      });
    }
    if (name === 'knowledge migrate plan') {
      const policy = options.input ? { ...data } : undefined;
      for (const key of Object.keys(data)) delete data[key];
      Object.assign(data, {
        policy,
        refreshParsing: options.reparse ?? false,
        vaultIds: options.vault ?? [],
      });
    } else if (options.vault) {
      if (options.vault.length !== 1) throw Error('Choose one --vault.');
      data.vaultId = options.vault[0];
    }
    if (options.companion) data.personaId = options.companion;
    for (const k of ['folder', 'strategy', 'archived'] as const)
      if (options[k] !== undefined) data[k] = options[k];
    for (const k of ['revision', 'offset', 'limit'] as const)
      if (options[k] !== undefined) data[k] = Number(options[k]);
    if (name === 'knowledge search') data.strategy ??= 'hybrid';
    if (name === 'knowledge import' && data.source) data.source = resolve(data.source);
    for (const key of spec.required ?? [])
      if (data[key === 'vault' ? 'vaultId' : key] === undefined) throw Error('Missing --' + key);
    if (name === 'knowledge move' && data.folder === undefined)
      throw Error('Missing --folder PATH');
    if (spec.write) submitted = options['request-id'] ?? randomUUID();
    const result = await rpc('operation', {
      name,
      input: data,
      confirm: options.confirm,
      dryRun: options['dry-run'],
      requestId: submitted,
    });
    if (name === 'backup run' && result.state === 'accepted' && !options['no-wait']) {
      const receipt = await waitFor(
        () => rpc('request.status', { requestId: submitted }),
        (r) => r.state !== 'accepted',
      );
      return receipt.result ?? receipt;
    }
    return result;
  }
  if (command === 'task' && args.length === 3 && ['status', 'run'].includes(args[0])) {
    const [action, type, id] = args;
    const params = { type, id, requestId: options['request-id'] };
    if (action === 'status') return rpc('task.status', params);
    const requestId = params.requestId ?? randomUUID();
    submitted = requestId;
    const accepted = await rpc('task.run', { ...params, requestId });
    if (options.wait && accepted.tracking === false) return { ...accepted, waiting: false };
    return options.wait
      ? waitFor(
          () => rpc('task.status', { ...params, requestId }),
          (result) => Boolean(result.runId && !['pending', 'running'].includes(result.state ?? '')),
        )
      : accepted;
  }
  if (command === 'chat-status' && args.length === 1)
    return rpc('chat.status', { requestId: args[0] });
  if (command === 'chat' && args.length > 0) {
    const requestId = options['request-id'] ?? randomUUID();
    submitted = requestId;
    const text =
      args.length === 1 && args[0] === '-'
        ? await new Promise<string>((done, reject) => {
            let value = '';
            process.stdin.setEncoding('utf8');
            process.stdin.on('data', (s) => {
              value += s;
              if (value.length > 100000) {
                process.stdin.destroy();
                reject(Error('Input exceeds 100000 characters.'));
              }
            });
            process.stdin.once('end', () => done(value));
            process.stdin.once('error', reject);
          })
        : args.join(' ');
    const receipt = await rpc('chat.send', {
      role: options.companion ?? options.role,
      conversationId: options.conversation,
      requestId,
      text,
      attachments: await Promise.all(
        (options.attach ?? []).map(async (file) => {
          if ((await stat(resolve(file))).size > 8 * 1024 * 1024)
            throw Error('Attachment exceeds 8 MB.');
          const bytes = await readFile(resolve(file));
          if (bytes.length > 8 * 1024 * 1024) throw Error('Attachment exceeds 8 MB.');
          const mime: Record<string, string> = {
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.webp': 'image/webp',
            '.gif': 'image/gif',
          };
          return {
            name: basename(file),
            mediaType: mime[extname(file).toLowerCase()] ?? 'application/octet-stream',
            data: bytes.toString('base64'),
          };
        }),
      ),
    });
    if (options['no-wait']) return receipt;
    const sent = new Set<string>();
    const result = await waitFor(
      async () => {
        const row = await rpc('chat.status', { requestId });
        if (options['stream-json'])
          for (const delivery of row.deliveries ?? []) {
            if (
              delivery.state !== 'delivered' ||
              delivery.targetId !== 'core.chat' ||
              sent.has(delivery.id)
            )
              continue;
            sent.add(delivery.id);
            process.stdout.write(JSON.stringify({ type: 'message', data: delivery }) + '\n');
          }
        return row;
      },
      (result) => !['queued', 'running'].includes(result.state ?? ''),
    );
    if (!options.json && result.state === 'succeeded' && result.text) return result.text;
    return result;
  }
  throw new Error('Invalid command. Run echo-companion --help.');
}

try {
  const result = await run();
  if (
    typeof result !== 'string' &&
    ['failed', 'unknown', 'cancelled', 'paused'].includes(result?.state)
  )
    process.exitCode = 1;
  console.log(
    options['stream-json']
      ? JSON.stringify({ type: 'result', data: result })
      : typeof result === 'string'
        ? result.trimEnd()
        : JSON.stringify(result, null, options.json ? 0 : 2),
  );
} catch (error) {
  process.exitCode = 1;
  const message = error instanceof Error ? error.message : 'Echo CLI request failed.';
  if (options.json) console.log(JSON.stringify({ error: message, requestId: submitted }));
  else console.error(submitted ? message + '\nRequest ID: ' + submitted : message);
}
