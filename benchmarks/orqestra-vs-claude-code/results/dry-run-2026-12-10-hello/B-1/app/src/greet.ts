export const MAX_NAME_LENGTH = 50;

export function greet(name: unknown): {
  status: number;
  body: { message: string } | { error: string };
} {
  const trimmed = typeof name === 'string' ? name.trim() : '';

  if (trimmed.length > MAX_NAME_LENGTH) {
    return {
      status: 400,
      body: { error: 'name must be at most 50 characters' },
    };
  }

  return {
    status: 200,
    body: { message: trimmed ? `hello ${trimmed}` : 'hello' },
  };
}