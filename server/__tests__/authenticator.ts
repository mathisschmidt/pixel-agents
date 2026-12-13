import * as crypto from 'crypto';

/** A software authenticator: one ES256 passkey, "none" attestation. */
export function authenticator(rpId: string, origin: string) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const id = crypto.randomBytes(16);
  const sha256 = (data: Buffer | string) => crypto.createHash('sha256').update(data).digest();
  let counter = 0;

  // Just enough CBOR for an attestation object and a COSE key.
  const head = (major: number, n: number) =>
    n < 24
      ? Buffer.from([(major << 5) | n])
      : n < 256
        ? Buffer.from([(major << 5) | 24, n])
        : Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  const cbor = (value: unknown): Buffer => {
    if (typeof value === 'number') return value < 0 ? head(1, -1 - value) : head(0, value);
    if (typeof value === 'string')
      return Buffer.concat([head(3, value.length), Buffer.from(value)]);
    if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
    const entries = [...(value as Map<unknown, unknown>)];
    return Buffer.concat([head(5, entries.length), ...entries.flat().map(cbor)]);
  };

  const authData = (flags: number, attested = Buffer.alloc(0)) => {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(++counter);
    return Buffer.concat([sha256(rpId), Buffer.from([flags]), count, attested]);
  };
  const clientData = (type: string, challenge: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin }));
  const credential = (response: Record<string, string>) => ({
    id: id.toString('base64url'),
    rawId: id.toString('base64url'),
    type: 'public-key',
    clientExtensionResults: {},
    response,
  });
  const PRESENT = 0x01;
  const VERIFIED = 0x04;
  const ATTESTED = 0x40;

  return {
    create({ challenge }: { challenge: string }) {
      const key = cbor(
        new Map<number, number | Buffer>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, Buffer.from(x!, 'base64url')],
          [-3, Buffer.from(y!, 'base64url')],
        ]),
      );
      const attested = Buffer.concat([Buffer.alloc(16), Buffer.from([0, id.length]), id, key]);
      const attestation = new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData(PRESENT | VERIFIED | ATTESTED, attested)],
      ]);
      return credential({
        clientDataJSON: clientData('webauthn.create', challenge).toString('base64url'),
        attestationObject: cbor(attestation).toString('base64url'),
      });
    },
    get({ challenge }: { challenge: string }, { userVerified = true } = {}) {
      const data = authData(PRESENT | (userVerified ? VERIFIED : 0));
      const client = clientData('webauthn.get', challenge);
      return credential({
        clientDataJSON: client.toString('base64url'),
        authenticatorData: data.toString('base64url'),
        signature: crypto
          .sign('sha256', Buffer.concat([data, sha256(client)]), privateKey)
          .toString('base64url'),
      });
    },
  };
}
