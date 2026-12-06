import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createConnection, isIP } from 'node:net';
import { connect as connectTls } from 'node:tls';

function readReply(socket, signal) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let size = 0;
    let status;
    const lines = [];

    const finish = (error, reply) => {
      socket.off('data', onData).off('error', onError).off('close', onClose);
      signal.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(reply);
    };
    const onError = error => finish(error);
    const onClose = () => finish(new Error('SMTP connection closed'));
    const onAbort = () => finish(signal.reason);
    const onData = chunk => {
      size += chunk.length;
      if (size > 16_384) return finish(new Error('SMTP reply exceeds the size limit'));
      buffer += chunk.toString('utf8');
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        const match = /^(\d{3})([ -]?)(.*)$/.exec(line);
        if (!match || (!match[2] && match[3]) || (status && status !== Number(match[1]))) {
          return finish(new Error('Invalid SMTP reply'));
        }
        status = Number(match[1]);
        lines.push(match[3]);
        if (match[2] !== '-') return finish(null, { status, lines });
      }
    };

    if (signal.aborted) return onAbort();
    if (socket.destroyed) return onClose();
    socket.on('data', onData).once('error', onError).once('close', onClose);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const unknown = detail => ({ status: 'unknown', detail });
const enhanced = (reply, code) => reply.lines.some(line => line === code || line.startsWith(`${code} `));
const definitiveMissing = reply => reply.status === 550 && enhanced(reply, '5.1.1');
const defaultHelo = address => isIP(address) === 6 ? `[IPv6:${address}]` : `[${address}]`;

export async function probeMailbox({ email, domain, server, address, family, heloName, sender, signal }, {
  open = createConnection, upgrade = connectTls
} = {}) {
  let socket = open({ host: address, family, port: 25, signal });
  socket.on('error', () => {});
  const command = line => {
    const reply = readReply(socket, signal);
    if (!signal.aborted && !socket.destroyed) socket.write(`${line}\r\n`);
    return reply;
  };
  try {
    const welcome = await readReply(socket, signal);
    if (welcome.status !== 220) return unknown('smtp_greeting_rejected');
    const identity = heloName || defaultHelo(socket.localAddress);
    let greeting = await command(`EHLO ${identity}`);
    if ([500, 502, 504].includes(greeting.status)) greeting = await command(`HELO ${identity}`);
    if (greeting.status !== 250) return unknown('smtp_greeting_rejected');

    if (greeting.lines.some(line => /^STARTTLS(?:\s|$)/i.test(line))) {
      if ((await command('STARTTLS')).status !== 220) return unknown('smtp_tls_unavailable');
      socket = upgrade({ socket, servername: server, rejectUnauthorized: true });
      socket.on('error', () => {});
      try {
        await once(socket, 'secureConnect', { signal });
      } catch {
        return unknown('smtp_tls_failed');
      }
      if ((await command(`EHLO ${identity}`)).status !== 250) return unknown('smtp_greeting_rejected');
    }

    if ((await command(`MAIL FROM:<${sender}>`)).status !== 250) return unknown('smtp_sender_rejected');
    const target = await command(`RCPT TO:<${email}>`);
    if (definitiveMissing(target)) return { status: 'invalid', detail: 'mailbox_not_found' };
    if (target.status >= 500 && enhanced(target, '5.2.1')) return { status: 'invalid', detail: 'mailbox_disabled' };
    if (enhanced(target, '4.2.2') || enhanced(target, '5.2.2')) return { status: 'risky', detail: 'mailbox_full' };
    if (target.status >= 400 && target.status < 500) return unknown('smtp_temporary_failure');
    if (target.status !== 250) return unknown('smtp_recipient_unconfirmed');

    if ((await command('RSET')).status !== 250 || (await command(`MAIL FROM:<${sender}>`)).status !== 250) {
      return unknown('catch_all_check_unavailable');
    }
    const control = await command(`RCPT TO:<probe-${randomBytes(12).toString('hex')}@${domain}>`);
    if (definitiveMissing(control)) return { status: 'verified', detail: 'recipient_accepted_control_rejected' };
    if (control.status === 250) return { status: 'catch_all', detail: 'sample_recipient_accepted' };
    return unknown('catch_all_check_inconclusive');
  } finally {
    if (!socket.destroyed && !signal.aborted) {
      const closing = readReply(socket, AbortSignal.any([signal, AbortSignal.timeout(300)]));
      socket.write('QUIT\r\n');
      await closing.catch(() => {});
    }
    socket.destroy();
  }
}
