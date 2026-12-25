'use client';

import { useQuery } from '@tanstack/react-query';
import { settingsRequest } from '@/components/settings/JevSection';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { type JevAssessment, jevReason } from '@/lib/jev/contract';

const EVIDENCE_LABELS: Record<string, string> = {
  reply: 'The request',
  action: 'What you must do',
  waiting: 'What you wait for',
  change: 'What changed',
};

/** The Mail sorting setting decides if the reason is available at all. */
export function useMailReason(assessment?: JevAssessment | null): boolean {
  const settings = useQuery({
    queryKey: ['jev-settings'],
    queryFn: () => settingsRequest(),
    staleTime: 60_000,
    enabled: Boolean(assessment),
  });
  return Boolean(assessment) && settings.data?.preferences.showExplanations !== false;
}

/** Why this mail needs attention, with the words from the mail that say so. */
export function MailReason({ assessment }: { assessment: JevAssessment }) {
  const evidence = [
    ...assessment.obligations.map((item) => ({ kind: item.kind as string, ...item.evidence })),
    ...(assessment.changeEvidence ? [{ kind: 'change', ...assessment.changeEvidence }] : []),
  ];
  return (
    <div className="space-y-3 text-[13px] leading-relaxed">
      <p>{jevReason(assessment)}</p>
      {evidence.map((item) => (
        <figure key={`${item.kind}:${item.messageId}`}>
          <figcaption className="text-[12px] text-[var(--color-text-muted)]">
            {EVIDENCE_LABELS[item.kind] ?? 'From the mail'}
          </figcaption>
          <blockquote className="mt-1 whitespace-pre-wrap border-l-2 border-[var(--color-border)] pl-3">
            {item.text}
          </blockquote>
        </figure>
      ))}
    </div>
  );
}

export function MailReasonDialog({
  assessment,
  open,
  onOpenChange,
}: {
  assessment?: JevAssessment | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  if (!assessment) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="max-h-[80vh] overflow-y-auto sm:max-w-md">
        <DialogTitle>Why this mail is here</DialogTitle>
        <MailReason assessment={assessment} />
      </DialogContent>
    </Dialog>
  );
}
