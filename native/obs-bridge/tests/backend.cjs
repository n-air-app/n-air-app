'use strict';

const mode = process.argv[2];
if (mode === 'stall') {
  process.stdin.pause();
  setInterval(() => {}, 1000);
} else {
  let pending = Buffer.alloc(0);
  const send = (sequence, body, length) => {
    const bytes = Buffer.from(body);
    const header = Buffer.alloc(8);
    header.writeUInt32LE(sequence, 0);
    header.writeUInt32LE(length ?? bytes.length, 4);
    process.stdout.write(header);
    if (length === undefined) process.stdout.write(bytes);
  };
  process.stdin.on('data', chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 8) {
      const sequence = pending.readUInt32LE(0);
      const length = pending.readUInt32LE(4);
      if (pending.length < length + 8) return;
      const body = pending.subarray(8, length + 8).toString('utf8');
      pending = pending.subarray(length + 8);
      if (mode === 'die') process.exit(0);
      if (mode === 'silent') continue;
      if (mode === 'wrong') send(sequence + 1, body);
      else if (mode === 'oversized') send(sequence, '', 16 * 1024 * 1024 + 1);
      else if (mode === 'args') send(sequence, JSON.stringify(process.argv.slice(3)));
      else if (mode === 'events') {
        for (let i = 0; i < 10; i++) send(0, String(i));
        send(sequence, body);
      } else if (mode === 'meter-snapshots') {
        const event = (session, index) => JSON.stringify({ version: 1, session, event: 'volmeter', value: [index] });
        for (let i = 0; i < 200; i++) send(0, event('a', i));
        send(0, JSON.stringify({ version: 1, session: 'a', event: 'output', value: 'started' }));
        send(0, event('b', 1));
        send(0, event('a', 200));
        send(sequence, body);
      } else if (mode === 'overflow') {
        for (let i = 0; i < 200; i++) send(0, String(i));
      } else if (mode === 'idle-overflow') {
        send(sequence, body);
        setTimeout(() => {
          for (let i = 0; i < 200; i++) send(0, String(i));
        }, 50);
      } else send(sequence, body);
    }
  });
}
