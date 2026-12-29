import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, writeFile, unlink, rmdir } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { zip } from 'fflate';
import { z } from 'zod';
import { id, invariant } from '../../packages/contracts/index.ts';
import { safeName } from '../../packages/kernel/attachments.ts';

export type Part = { part: string; name: string; type: string; bytes: number };
type Node = {
  part?: string;
  type: string;
  disposition?: string;
  parameters?: Record<string, string>;
  dispositionParameters?: Record<string, string>;
  size?: number;
  childNodes?: Node[];
};
const bodyLimit = 5_000_000,
  fileLimit = 32 * 1024 * 1024,
  totalLimit = 64 * 1024 * 1024;
const partNo = /^[1-9]\d*(\.[1-9]\d*)*$/;
export const exportInput = z
  .strictObject({
    id: id.optional(),
    ids: z.array(id).min(1).max(20).optional(),
    part: z.string().max(120).regex(partNo).optional(),
    pdfOnly: z.boolean().default(false),
  })
  .refine(
    (v) => !!v.id !== !!v.ids && (!v.part || (!!v.id && !v.pdfOnly)),
    '请指定一封邮件的附件编号，或选择最多 20 封邮件打包。',
  );

export function mailParts(root: Node) {
  const attachments: Part[] = [],
    text: Part[] = [];
  const visit = (node: Node, isRoot = false) => {
    const part = node.part || (isRoot ? '1' : '');
    const type = node.type.toLowerCase();
    const name = node.dispositionParameters?.filename || node.parameters?.name || '';
    if (node.childNodes?.length && node.disposition?.toLowerCase() !== 'attachment' && !name) {
      for (const child of node.childNodes) visit(child);
      return;
    }
    if (!partNo.test(part) || part.length > 120) return;
    const bytes = node.size ?? 0;
    if (
      !name &&
      node.disposition?.toLowerCase() !== 'attachment' &&
      ['text/plain', 'text/html'].includes(type)
    ) {
      text.push({ part, type, bytes, name: '' });
      return;
    }
    if (!name && node.disposition?.toLowerCase() === 'inline' && type.startsWith('image/')) return;
    attachments.push({
      part,
      type,
      bytes,
      name: safeName(
        (name || 'part-' + part + (type === 'application/pdf' ? '.pdf' : '')).replace(
          /[\u202a-\u202e\u2066-\u2069]/g,
          '',
        ),
      ),
    });
  };
  visit(root, true);
  return { attachments, text };
}
async function download(
  c: any,
  uid: number,
  part: Part,
  signal: AbortSignal,
  limit: number,
  body = false,
) {
  signal.throwIfAborted();
  const { content } = await c.download(uid, part.part, {
    uid: true,
    decodeText: body,
    maxBytes: limit + 1,
  });
  invariant(content, 'mail_part_missing', '邮件或附件已不存在，请重新同步。');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const part of content) {
    signal.throwIfAborted();
    const buf = Buffer.from(part);
    bytes += buf.length;
    invariant(bytes <= limit, 'mail_part_limit', '文件过大，单个附件上限 32 MB，单次合计上限 64 MB。');
    chunks.push(buf);
  }
  signal.throwIfAborted();
  return Buffer.concat(chunks, bytes);
}
export async function readBody(c: any, uid: number, root: Node, signal: AbortSignal) {
  const { attachments, text } = mailParts(root);
  const parts = text.filter((p) => p.type === 'text/plain');
  const selection = parts.length ? parts : text;
  const fragments: string[] = [];
  let left = bodyLimit;
  for (const node of selection) {
    if (node.bytes > left || left <= 0) return { attachments, bodyOmitted: true };
    let bytes: Buffer;
    try {
      bytes = await download(c, uid, node, signal, left, true);
    } catch (e) {
      if ((e as any).code === 'mail_part_limit') return { attachments, bodyOmitted: true };
      throw e;
    }
    left -= bytes.length;
    if (node.type === 'text/html') {
      const { simpleParser } = await import('mailparser');
      const parsed = await simpleParser(
        Buffer.concat([Buffer.from('Content-Type: text/html; charset=utf-8\r\n\r\n'), bytes]),
      );
      fragments.push(parsed.text ?? '');
    } else fragments.push(bytes.toString('utf8'));
  }
  return { text: fragments.join('\n'), attachments, bodyOmitted: false };
}
function uniqueName(wanted: string, seen: Set<string>) {
  const ext = extname(wanted),
    base = wanted.slice(0, wanted.length - ext.length);
  let name = wanted;
  for (let n = 2; seen.has(name.toLowerCase()); n++) name = base + ' (' + n + ')' + ext;
  seen.add(name.toLowerCase());
  return name;
}
function asZip(files: Record<string, Uint8Array>) {
  return new Promise<Uint8Array>((resolve, reject) =>
    zip(files, { level: 0 }, (err, data) => (err ? reject(err) : resolve(data))),
  );
}

export async function exportAttachments(
  input: z.infer<typeof exportInput>,
  parent: string,
  signal: AbortSignal,
  open: (id: string, fn: (c: any, uid: number, parts: Part[]) => Promise<void>) => Promise<void>,
  check: () => void,
) {
  const ids = [...new Set(input.ids ?? [input.id!])];
  const files: Record<string, Uint8Array> = Object.create(null);
  const hashes = new Set<string>(),
    names = new Set<string>();
  let bytes = 0,
    duplicates = 0,
    skippedMessages = 0,
    count = 0;
  for (const id of ids) {
    check();
    signal.throwIfAborted();
    await open(id, async (c, uid, parts) => {
      const selected = parts.filter((p) =>
        input.part
          ? p.part === input.part
          : !input.pdfOnly || p.type === 'application/pdf' || /\.pdf$/i.test(p.name),
      );
      invariant(!input.part || selected.length === 1, 'mail_part_missing', '该邮件中找不到指定附件。');
      if (!selected.length) skippedMessages++;
      for (const p of selected) {
        invariant(++count <= 80, 'mail_part_limit', '每次最多处理 80 个附件。');
        const data = await download(c, uid, p, signal, Math.min(fileLimit, totalLimit - bytes));
        invariant(data.length > 0, 'mail_part_empty', '附件为空，未生成文件。');
        if (input.pdfOnly)
          invariant(
            data.subarray(0, 1024).includes('%PDF-'),
            'mail_part_invalid',
            '有附件标为 PDF，但缺少 PDF 文件头。请单独核对后再下载。',
          );
        bytes += data.length;
        const hash = createHash('sha256').update(data).digest('hex');
        if (hashes.has(hash)) {
          duplicates++;
          continue;
        }
        hashes.add(hash);
        const name = uniqueName(
          input.pdfOnly && !/\.pdf$/i.test(p.name) ? p.name + '.pdf' : p.name,
          names,
        );
        files[name] = data;
      }
    });
  }
  const fileNames = Object.keys(files);
  invariant(
    fileNames.length,
    'mail_no_files',
    input.pdfOnly ? '所选邮件中没有 PDF 附件。' : '所选邮件中没有附件。',
  );
  const name = input.part ? fileNames[0] : input.pdfOnly ? 'PDF.zip' : 'attachments.zip';
  const data = input.part ? files[name] : await asZip(files);
  check();
  signal.throwIfAborted();
  await mkdir(parent, { recursive: true });
  invariant((await realpath(parent)) === parent, 'attachment_path', '附件导出目录的位置已变化。');
  const folder = await mkdtemp(join(parent, 'mail-')),
    path = join(folder, name);
  try {
    await writeFile(path, data, { flag: 'wx', signal, mode: 0o600 });
    check();
    signal.throwIfAborted();
    return {
      name,
      path,
      folderId: folder.slice(parent.length + 1),
      count: fileNames.length,
      bytes: data.length,
      duplicates,
      skippedMessages,
    };
  } catch (e) {
    if ((e as any).code !== 'EEXIST') await unlink(path).catch(() => {});
    await rmdir(folder).catch(() => {});
    throw e;
  }
}
