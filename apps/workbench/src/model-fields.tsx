import { z } from 'zod';
import { PathInput } from './ui.tsx';
import { t } from './i18n.ts';
export const defaults = (schema: any) => {
  try {
    return z.fromJSONSchema(schema).parse({}) as any;
  } catch {
    return {};
  }
};
export function Fields({ fields, value, onChange }: any) {
  return fields.map((f: any) => (
    <label className="field" key={f.key}>
      <span>{t(f.label)}</span>
      {f.type === 'boolean' ? (
        <input
          type="checkbox"
          checked={value[f.key] ?? false}
          onChange={(e) => onChange(f.key, e.target.checked)}
        />
      ) : f.type === 'path' ? (
        <PathInput
          label={t(f.label)}
          directory={f.pathMode === 'directory'}
          value={value[f.key] ?? ''}
          onChange={(v: string) => onChange(f.key, v)}
        />
      ) : ['textarea', 'string-list'].includes(f.type) ? (
        <textarea
          aria-label={t(f.label)}
          rows={3}
          value={Array.isArray(value[f.key]) ? value[f.key].join('\n') : (value[f.key] ?? '')}
          onChange={(e) =>
            onChange(f.key, f.type === 'string-list' ? e.target.value.split('\n') : e.target.value)
          }
        />
      ) : f.type === 'select' ? (
        <select
          aria-label={t(f.label)}
          value={value[f.key] ?? ''}
          onChange={(e) => onChange(f.key, e.target.value)}
        >
          {f.options.map((o: string) => (
            <option key={o} value={o}>
              {t(f.optionLabels?.[o] ?? o)}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={f.type === 'number' ? 'number' : 'text'}
          value={value[f.key] ?? ''}
          onChange={(e) =>
            onChange(f.key, f.type === 'number' ? Number(e.target.value) : e.target.value)
          }
        />
      )}
    </label>
  ));
}
