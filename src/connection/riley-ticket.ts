export type TicketProvider = () => Promise<string | null | undefined>;

// Recognition is optional. A blocked or slow host must not prevent a conversation.
export async function readTicket(get: TicketProvider) {
  try {
    return (await Promise.race([get(), new Promise<null>((resolve) => setTimeout(resolve, 2000, null))])) || undefined;
  } catch {
    return undefined;
  }
}
