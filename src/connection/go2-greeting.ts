/** Only these public parameters are needed to post the encrypted offer. */
export interface Go2Greeting { publicKey: string; pathEnding: string }

export function publicGreeting(data1: string): Go2Greeting {
  const tail = data1.slice(-10);
  let pathEnding = '';
  for (let i = 1; i < tail.length; i += 2) {
    const index = 'ABCDEFGHIJ'.indexOf(tail[i]);
    pathEnding += index >= 0 ? String(index) : '0';
  }
  return { publicKey: data1.slice(10, -10), pathEnding };
}
