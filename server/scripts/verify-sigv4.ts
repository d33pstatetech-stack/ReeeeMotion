/**
 * Verifies server/src/lib/sigv4.ts against AWS's published reference example.
 *
 * Source: "Signature Calculations for the Authorization Header: Transferring
 * Payload in a Single Chunk (AWS Signature Version 4) — Example: GET Object"
 * https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sig-v4-header-based-auth.html
 *
 * Run with:  cd server && npx tsx scripts/verify-sigv4.ts
 */
import { signRequest } from "../src/lib/sigv4";

const EXPECTED_SIGNATURE =
  "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41";
const EMPTY_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const signed = signRequest({
  method: "GET",
  url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
  payloadHash: EMPTY_SHA256,
  region: "us-east-1",
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  extraSignedHeaders: { Range: "bytes=0-9" },
  now: new Date("2013-05-24T00:00:00.000Z"),
});

const failures: string[] = [];

const expectedAuth =
  "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
  "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
  `Signature=${EXPECTED_SIGNATURE}`;

if (signed.amzDate !== "20130524T000000Z") {
  failures.push(`x-amz-date was ${signed.amzDate}`);
}
if (signed.authorization !== expectedAuth) {
  failures.push(
    `Authorization mismatch\n  expected: ${expectedAuth}\n  actual:   ${signed.authorization}`,
  );
}
if (!signed.authorization.endsWith(EXPECTED_SIGNATURE)) {
  failures.push("signature does not match AWS's published value");
}

if (failures.length > 0) {
  console.error("✖ SigV4 verification FAILED");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log("✓ SigV4 matches AWS's published GET Object example");
console.log(`  signature: ${EXPECTED_SIGNATURE}`);
