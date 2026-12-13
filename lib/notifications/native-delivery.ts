import { api, convexMutation, convexQuery } from '@/lib/hosted/convex';
import { truncateText } from '@/lib/shared/text';
import { APNsDeliveryError, sendAPNsPush } from './apns';
import type { NotificationEnvelope } from './delivery';
import { nativePushDisabledReason } from './mobile-preferences';

interface NativeDeliveryContext {
  notification: {
    _id: string;
    userId: string;
    title: string;
    body: string;
    deepLink: string;
    type: string;
  };
  mobileDevices: Array<{
    token: string;
    environment: 'development' | 'production';
  }>;
  deliveries: Array<{ channel: string; status: string }>;
  nativeDeviceDeliveries?: Array<{
    token: string;
    status: 'delivered' | 'expired' | 'failed';
  }>;
  preference?: {
    nativePushEnabled?: boolean;
    newMailPushEnabled?: boolean;
    urgentMailPushEnabled?: boolean;
    eventSuggestionPushEnabled?: boolean;
  } | null;
}

export interface NativeDeliveryOptions {
  /** Marks the push so the woken app refreshes one-time codes on arrival. */
  codeAvailable?: true;
  /** APNs collapse id: a later push with the same id replaces this one (Needs you). */
  collapseId?: string;
  /** The time-sensitive interruption level (Needs you). */
  timeSensitive?: true;
  /** The obligation that the push names (Needs you). A summary push names none. */
  obligationId?: string;
}

interface NativeDeliveryDependencies {
  query: typeof convexQuery;
  mutate: typeof convexMutation;
  send: typeof sendAPNsPush;
}

const defaultDependencies: NativeDeliveryDependencies = {
  query: convexQuery,
  mutate: convexMutation,
  send: sendAPNsPush,
};

export async function dispatchNativeNotification(
  userId: string,
  notificationId: string,
  dependencies: NativeDeliveryDependencies = defaultDependencies,
  options: NativeDeliveryOptions = {},
) {
  const context = await dependencies.query<NativeDeliveryContext | null>(
    api.albatrossNotifications.nativeDeliveryContext,
    { userId, notificationId },
  );
  if (!context?.notification) return { sent: 0, failed: 0, skipped: 'not_found' as const };
  // Reply follow-ups are Work notices in the activity list. They still
  // name a mail message and must respect the phone's mail alert switch.
  const isReply =
    context.notification.type === 'work_question' &&
    context.notification.deepLink.startsWith('/mail/thread?');
  const isDecision = context.notification.deepLink === '/?view=agents';
  const disabled = nativePushDisabledReason(
    isReply || isDecision ? 'mail_message' : context.notification.type,
    context.preference,
  );
  if (disabled) return { sent: 0, failed: 0, skipped: disabled };
  if (
    context.deliveries.some((delivery) => delivery.channel === 'native_push' && delivery.status === 'sent')
  ) {
    return { sent: 0, failed: 0, skipped: 'already_sent' as const };
  }
  if (!context.mobileDevices.length) return { sent: 0, failed: 0, skipped: 'no_devices' as const };
  const settledTokens = new Set(
    (context.nativeDeviceDeliveries || [])
      .filter((delivery) => delivery.status === 'delivered' || delivery.status === 'expired')
      .map((delivery) => delivery.token),
  );
  const pendingDevices = context.mobileDevices.filter((device) => !settledTokens.has(device.token));
  if (!pendingDevices.length) {
    const delivered = (context.nativeDeviceDeliveries || []).some(
      (delivery) => delivery.status === 'delivered',
    );
    await dependencies.mutate(api.albatrossNotifications.recordDelivery, {
      userId,
      notificationId,
      channel: 'native_push',
      status: delivered ? 'sent' : 'failed',
      error: delivered ? undefined : 'All registered devices are expired.',
    });
    return { sent: 0, failed: delivered ? 0 : settledTokens.size };
  }

  const envelope: NotificationEnvelope = {
    id: String(context.notification._id),
    userId,
    type: context.notification.type,
    title: context.notification.title,
    body: isReply ? 'Open the conversation to read the reply.' : context.notification.body,
    deepLink: context.notification.deepLink,
    ...(options.codeAvailable ? ({ codeAvailable: true } as const) : {}),
    ...(options.collapseId ? { collapseId: options.collapseId } : {}),
    ...(options.timeSensitive ? ({ timeSensitive: true } as const) : {}),
    ...(options.obligationId ? { obligationId: options.obligationId } : {}),
  };
  let sent = 0;
  let failed = 0;
  const providerIds: string[] = [];
  const deliveryErrors: string[] = [];
  const unresolvedErrors: string[] = [];
  const recordDevice = async (
    token: string,
    status: 'delivered' | 'expired' | 'failed',
    providerId?: string,
    error?: string,
  ) => {
    try {
      await dependencies.mutate(api.albatrossNotifications.recordNativeDeviceDelivery, {
        userId,
        notificationId,
        token,
        status,
        providerId,
        error,
      });
      return true;
    } catch (error) {
      const message = `Could not persist ${status} device receipt: ${
        error instanceof Error ? error.message : String(error)
      }`;
      deliveryErrors.push(message);
      unresolvedErrors.push(message);
      return false;
    }
  };
  for (const device of pendingDevices) {
    try {
      const result = await dependencies.send(envelope, device);
      if (result.providerId) providerIds.push(result.providerId);
      if (await recordDevice(device.token, 'delivered', result.providerId)) sent += 1;
      else failed += 1;
    } catch (error) {
      failed += 1;
      const message = error instanceof Error ? error.message : String(error);
      deliveryErrors.push(message);
      if (error instanceof APNsDeliveryError && error.invalidToken) {
        await recordDevice(device.token, 'expired', undefined, message);
      } else {
        unresolvedErrors.push(message);
        await recordDevice(device.token, 'failed', undefined, message);
      }
    }
  }
  const status = sent > 0 && unresolvedErrors.length === 0 ? 'sent' : 'failed';
  await dependencies.mutate(api.albatrossNotifications.recordDelivery, {
    userId,
    notificationId,
    channel: 'native_push',
    status,
    providerId: providerIds.join(',').slice(0, 500) || undefined,
    error: status === 'sent' ? undefined : truncateText(deliveryErrors.join('; '), 500),
  });
  return { sent, failed };
}
