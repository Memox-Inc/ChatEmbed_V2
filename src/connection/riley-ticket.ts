export type TicketProvider = () => Promise<string | null | undefined>;

// Recognition is optional. A blocked or slow host must not prevent a conversation.
export async function readTicket(get: TicketProvider) {
  try {
    return (await Promise.race([get(), new Promise<never>((_, reject) => setTimeout(reject, 2000))])) || undefined;
  } catch {
    console.warn('[Memox] Ticket unavailable');
    return undefined;
  }
}
