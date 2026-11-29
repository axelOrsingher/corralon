import "server-only";

import { createPrivateKey, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";

import type { SigningCredentials } from "./wsaa";

/**
 * Loads the ARCA certificate and private key. Server only: the key never leaves this
 * process, is never logged and never reaches a client bundle (`server-only` breaks the build
 * of any client module that imports this file).
 */

export interface LoadedCredentials extends SigningCredentials {
  /** Certificate validity end, to warn before it expires. */
  validTo: Date;
  subject: string;
}

export interface CredentialPaths {
  certPath: string;
  keyPath: string;
  passphrase?: string | null;
}

function readPem(path: string, what: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot read the ARCA ${what} at ${path}: ${reason}`);
  }
}

/**
 * Validates the pair and returns it ready to sign: the certificate parses, has not expired,
 * and matches the key; an encrypted key is decrypted with the passphrase (Node's crypto, so
 * any format OpenSSL writes works) and handed to the signer as unencrypted PKCS#8 in memory.
 */
export function parseCredentials(
  certificatePem: string,
  keyPem: string,
  passphrase: string | null = null,
  now: Date = new Date(),
): LoadedCredentials {
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(certificatePem);
  } catch (error) {
    throw new Error(`The ARCA certificate is not a valid PEM X.509 certificate (${String(error)})`);
  }
  let key;
  try {
    key = createPrivateKey(passphrase ? { key: keyPem, passphrase } : { key: keyPem });
  } catch (error) {
    throw new Error(
      `The ARCA private key cannot be read${passphrase ? " with ARCA_KEY_PASSPHRASE" : " (encrypted? set ARCA_KEY_PASSPHRASE)"}: ${String(error)}`,
    );
  }
  if (key.asymmetricKeyType !== "rsa") {
    throw new Error("The ARCA private key must be RSA (openssl genrsa -out key.pem 2048).");
  }
  if (!certificate.checkPrivateKey(key)) {
    throw new Error("The ARCA certificate does not belong to the private key (ARCA_CERT_PATH / ARCA_KEY_PATH).");
  }
  const validTo = new Date(certificate.validTo);
  if (validTo.getTime() <= now.getTime()) {
    throw new Error(`The ARCA certificate expired on ${validTo.toISOString()}. Generate a new one.`);
  }
  return {
    certificatePem: certificate.toString(),
    privateKeyPem: key.export({ type: "pkcs8", format: "pem" }).toString(),
    validTo,
    subject: certificate.subject,
  };
}

export function loadCredentials({ certPath, keyPath, passphrase }: CredentialPaths): LoadedCredentials {
  return parseCredentials(readPem(certPath, "certificate"), readPem(keyPath, "private key"), passphrase ?? null);
}
