export function hello(
  name: string | undefined,
): { status: 200; body: { message: string } } | { status: 400; body: { error: string } } {
  if (name !== undefined && name.length > 50) {
    return { status: 400, body: { error: 'Name must be at most 50 characters.' } };
  }

  return { status: 200, body: { message: name ? `hello ${name}` : 'hello' } };
}