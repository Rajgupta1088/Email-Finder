import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, createConnection } from 'node:net';
import { verifyMailbox, verificationProvider } from '../src/services/emailVerification.js';
import { probeMailbox } from '../src/services/smtpProbe.js';

const address = 'contact@business.test';
const mx = 'mx.business.test';
const dnsError = code => Object.assign(new Error(code), { code });

test('syntax, nonexistent domains, null MX, and private exchanges never open SMTP sessions', async () => {
  const locate = async () => { throw new Error('Private destinations are forbidden'); };
  const probe = async () => assert.fail('SMTP connection attempted without a public exchange');
  const check = (email, resolveMx) => verifyMailbox(email, { dns: { resolveMx }, locate, probe });

  assert.equal((await check('newline\r\n@business.test', () => assert.fail('DNS attempted'))).verification.detail, 'failed_syntax_check');
  assert.equal((await check('contact@business.test/path', () => assert.fail('DNS attempted'))).verification.detail, 'failed_syntax_check');
  assert.equal((await check(address, async () => { throw dnsError('ENOTFOUND'); })).verification.detail, 'domain_not_found');
  assert.equal((await check(address, async () => [{ exchange: '.', priority: 0 }])).verification.detail, 'domain_does_not_accept_mail');
  assert.equal((await check(address, async () => [{ exchange: mx, priority: 0 }])).verification.status, 'unknown');
});

test('implicit MX is used when address records exist and explicit MX is absent', async () => {
  const result = await verifyMailbox(address, {
    dns: {
      async resolveMx() { throw dnsError('ENODATA'); },
      async resolve4() { return ['8.8.4.4']; },
      async resolve6() { throw dnsError('ENODATA'); }
    },
    async locate(url) {
      assert.equal(url, 'https://business.test/');
      return { address: '8.8.4.4', family: 4 };
    },
    async probe(options) {
      assert.equal(options.email, address);
      return { status: 'verified', detail: 'recipient_accepted_control_rejected' };
    }
  });
  assert.equal(result.verification.provider, verificationProvider);
  assert.equal(result.verification.status, 'verified');
});

test('SMTP-blocked hosting keeps DNS validation without attempting a connection', async () => {
  const { verification } = await verifyMailbox(address, {
    smtpAvailable: false,
    dns: { resolveMx: async () => [{ exchange: mx, priority: 0 }] },
    locate: () => assert.fail('Mail exchanger should not be resolved'),
    probe: () => assert.fail('SMTP should not be attempted')
  });
  assert.equal(verification.status, 'unknown');
  assert.equal(verification.domainValidated, true);
});

test('SMTP verification distinguishes acceptance, missing mailboxes, catch-all and inconclusive replies', async t => {
  const cases = [
    { name: 'accepted and control rejected', recipient: '250 2.1.5 OK', control: '550 5.1.1 mailbox not found', status: 'verified' },
    { name: 'catch-all', recipient: '250 OK', control: '250 OK', status: 'catch_all' },
    { name: 'missing mailbox', recipient: '550 5.1.1 mailbox not found', status: 'invalid' },
    { name: 'policy rejection', recipient: '550 5.7.1 denied', status: 'unknown' },
    { name: 'greylisting', recipient: '451 4.7.1 try later', status: 'unknown' },
    { name: 'mailbox full', recipient: '452 4.2.2 mailbox full', status: 'risky' },
    { name: 'unconfirmed control rejection', recipient: '250 OK', control: '550 5.7.1 denied', status: 'unknown' }
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const commands = [];
      const server = createServer(socket => {
        socket.setEncoding('utf8');
        socket.write('220 test SMTP\r\n');
        let buffer = '';
        socket.on('data', data => {
          buffer += data;
          let end;
          while ((end = buffer.indexOf('\r\n')) !== -1) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            commands.push(line);
            if (line.startsWith('EHLO ')) socket.write('250-test\r\n250 ENHANCEDSTATUSCODES\r\n');
            else if (line === `RCPT TO:<${address}>`) socket.write(`${scenario.recipient}\r\n`);
            else if (line.startsWith('RCPT TO:<probe-')) socket.write(`${scenario.control}\r\n`);
            else if (line === 'QUIT') socket.end('221 bye\r\n');
            else socket.write('250 OK\r\n');
          }
        });
      }).listen(0, '127.0.0.1');
      await once(server, 'listening');
      try {
        const result = await probeMailbox({ email: address, domain: 'business.test', server: mx,
          address: '127.0.0.1', family: 4, heloName: 'checks.business.test', sender: '', signal: AbortSignal.timeout(3000) }, {
          open: options => createConnection({ ...options, port: server.address().port })
        });
        assert.equal(result.status, scenario.status);
        assert.equal(commands.filter(command => command.startsWith('RCPT TO:')).length, scenario.control ? 2 : 1);
        assert.ok(commands.every(command => /^(?:EHLO |MAIL FROM:|RCPT TO:|RSET$|QUIT$)/.test(command)));
      } finally {
        await new Promise(resolve => server.close(resolve));
      }
    });
  }
});
