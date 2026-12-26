'use client';

import { useConvexAuth, useQuery } from 'convex/react';
import type { DailyCheckinData } from '@/components/albatross/DailyCheckin';
import { api } from '@/convex/_generated/api';
import {
  CENTER_NOTIFICATION_TYPES,
  type NotificationRow,
  type PendingApproval,
  type PendingQuestion,
  projectNotifications,
} from './model';

/**
 * Both the footer and page subscribe to these exact owners and bounds. The
 * option has no effect now: nothing here reads the current move. It stays so
 * that the Needs you callers compile.
 */
export function useNotifications(_options: { execution?: boolean } = {}) {
  const { isAuthenticated, isLoading: authLoading } = useConvexAuth();
  const center = useQuery(
    api.albatrossNotifications.liveCenter,
    isAuthenticated ? { limit: 100, types: [...CENTER_NOTIFICATION_TYPES] } : 'skip',
  ) as { notifications: NotificationRow[] } | undefined;
  const questions = useQuery(
    api.albatrossWorkV2.livePendingQuestions,
    isAuthenticated ? { limit: 100 } : 'skip',
  ) as PendingQuestion[] | undefined;
  const approvals = useQuery(api.albatrossWork.listApprovals, isAuthenticated ? { limit: 200 } : 'skip') as
    | PendingApproval[]
    | undefined;
  const checkin = useQuery(api.albatrossNotifications.currentCheckin, isAuthenticated ? {} : 'skip') as
    | (DailyCheckinData & { createdAt?: number })
    | null
    | undefined;
  const isLoading =
    authLoading ||
    (isAuthenticated && [center, questions, approvals, checkin].some((value) => value === undefined));
  return {
    isLoading,
    isAuthenticated,
    projection: projectNotifications({
      notifications: center?.notifications || [],
      questions: questions || [],
      approvals: approvals || [],
      checkin: checkin || null,
    }),
    checkin: checkin || null,
  };
}
