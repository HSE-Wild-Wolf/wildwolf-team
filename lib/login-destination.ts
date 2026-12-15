// Only approved internal handoffs may survive sign-in. Never accept an arbitrary redirect URL.
export function loginDestination(value: unknown): string {
  return value === "/inventory/new" ? "/inventory/new" : "/";
}
