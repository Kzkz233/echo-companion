import type { Proof } from '../../../packages/kernel/execution-evidence.ts';
import { t } from './i18n.ts';
import { AppTime } from './message-time.tsx';
export function ExecutionProof({ proof }: { proof?: Proof }) {
  if (!proof) return null;
  const { steps, receipts } = proof;
  return (
    <section className="execution-proof" aria-label={t('执行凭据')}>
      <strong>{t('执行凭据')}</strong>
      {receipts.map((row) => (
        <div key={row.name} className="row wrap">
          <span>{t('Echo 已确认')}</span>
          <code>{row.name}</code>
          {row.count > 1 && <span>× {row.count}</span>}
          {row.build && (
            <span>
              {row.build.desktop} · {row.build.revision} ·{' '}
              {t(row.build.consistent ? '构建一致' : '构建不一致')}
            </span>
          )}
          <small>
            <AppTime at={row.at} />
          </small>
        </div>
      ))}
      {proof.omitted > 0 && <small>{t('另有 {count} 次调用', { count: proof.omitted })}</small>}
      {!!(steps.completed + steps.failed + steps.cancelled + steps.unconfirmed) && (
        <small>
          {t('工作端步骤')} ·{' '}
          {[
            [steps.completed, '已执行'],
            [steps.failed, '失败'],
            [steps.cancelled, '已取消'],
            [steps.unconfirmed, '未确认'],
          ]
            .filter(([v]) => v)
            .map(([v, label]) => t(String(label)) + ' ' + v)
            .join(' · ')}
        </small>
      )}
    </section>
  );
}
