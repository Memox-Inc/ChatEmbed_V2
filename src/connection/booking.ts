export interface BookingFrame {
  type?: string;
  request_id?: string;
  name?: string;
  email?: string;
  booking_token?: string;
}

// One relay per socket. The host owns the panel and can keep it after disconnect.
export function bookingRelay(send: (status: Record<string, unknown>) => void) {
  const event = 'memox-chat:booking-status';
  let pending: string | undefined;

  function reset() {
    if (!pending) return;
    pending = undefined;
    window.removeEventListener(event, onStatus);
  }

  function onStatus(e: Event) {
    const data = (e as CustomEvent).detail;
    if (data?.type !== 'booking_status' || data.request_id !== pending) return;
    const { type, request_id, status, uid, start_iso, time_zone } = data;
    if (status !== 'loaded' && status !== 'failed' && status !== 'booked') return;
    if (status !== 'loaded') reset();
    // Never echo arbitrary page text or the booking token to the conversation.
    send({ type, request_id, status, ...(status === 'booked' && { uid, start_iso, time_zone }) });
  }

  function show({ type, request_id, name, email, booking_token }: BookingFrame) {
    if (!request_id || !booking_token || typeof name !== 'string' || !email) return;
    pending = request_id;
    window.addEventListener(event, onStatus);
    window.dispatchEvent(new CustomEvent('memox-chat:show-booking', {
      detail: { type, request_id, name, email, booking_token },
    }));
  }

  return { show, reset };
}
