/** Waits for a condition instead of a fixed time (slow CI runners); throws after 20 s. */
export async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000
  while (!done()) {
    if (Date.now() > deadline) throw new Error('condition not met within 20 s')
    await Bun.sleep(5)
  }
}
