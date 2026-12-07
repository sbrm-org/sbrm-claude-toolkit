// flowwriter-keychain: the SBRM Toolkit Flow Writer's Mac signer (protocol 1).
// Written 12/4/26 by Daian Martinez's Claude for flow-writer-mac-signer-handoff (README_FIRST.md Part 5).
//
// It is the only program that touches the flow writer's key. It is a SCRIPT, run by Apple's own interpreter:
//     /usr/bin/swift -swift-version 5 flowwriter-keychain.swift <verb> [options]
// (not a compiled program: ThreatLocker on SBRM Macs kills unapproved binaries; Dylan 12/3/26).
//
// The key is RSA-2048, made INSIDE the login keychain, permanent and NOT extractable (route C, proven 12/3/26:
// the flags must be given at the top level of the call as well as in kSecPrivateKeyAttrs). The helper builds and
// signs its own self-signed certificate, so no private key file ever exists. Only KEY=value lines go to standard
// output; errors are one line on standard error. It never prints, writes or keeps private key material: the export
// checks report allowed/refused and drop whatever came back.
//
// Verbs (protocol 1):
//   version                                              PROTOCOL=1
//   make --label <text> --days <n> --out <path> [--test] THUMBPRINT=, NOTAFTER=, CER=, LABEL=, EXTRACTABLE=false, EXPORT=refused
//   cert --thumbprint <40 hex>                           CERT=<base64 DER>, NOTAFTER=, PROTOCOL=1
//   sign --thumbprint <40 hex> --alg RS256|PS256         (text on standard input) SIG=<base64>
//   export-check --thumbprint <40 hex>                   EXTRACTABLE=, CLEAR_EXPORT=, WRAPPED_EXPORT=
//   delete-test --thumbprint <40 hex>                    DELETED=<n>, LEFT=0   (TEST identities only)
//
// A --test label must start with "TEST "; a real label must not. make refuses a label already in the keychain.

import Foundation
import Security
import CryptoKit

let PROTOCOL = 1
let TEST_PREFIX = "TEST "

// ---------- output ----------

func fail(_ msg: String, _ status: OSStatus? = nil) -> Never {
    var line = "flowwriter-keychain: " + msg
    if let st = status {
        let text = (SecCopyErrorMessageString(st, nil) as String?) ?? "no text"
        line += " (OSStatus \(st): \(text))"
    }
    line = line.replacingOccurrences(of: "\n", with: " ")
    FileHandle.standardError.write((line + "\n").data(using: .utf8)!)
    exit(1)
}

func out(_ key: String, _ value: String) { print("\(key)=\(value)") }

func cfErr(_ e: Unmanaged<CFError>?) -> String {
    guard let err = e?.takeRetainedValue() else { return "unknown error" }
    return (CFErrorCopyDescription(err) as String?) ?? "error"
}

func iso(_ d: Date) -> String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime]
    f.timeZone = TimeZone(identifier: "UTC")
    return f.string(from: d)
}

// ---------- arguments ----------

var argv = Array(CommandLine.arguments.dropFirst())
guard let verb = argv.first else { fail("no verb given (version, make, cert, sign, export-check, delete-test)") }
argv.removeFirst()

func opt(_ name: String) -> String? {
    if let i = argv.firstIndex(of: name), i + 1 < argv.count { return argv[i + 1] }
    return nil
}
func flag(_ name: String) -> Bool { argv.contains(name) }

func thumbprintArg() -> String {
    guard let t = opt("--thumbprint") else { fail("--thumbprint <40 hex> is required") }
    let u = t.uppercased()
    guard u.count == 40, u.allSatisfy({ "0123456789ABCDEF".contains($0) }) else { fail("--thumbprint must be 40 hex characters") }
    return u
}

// ---------- keychain lookups ----------

func sha1Hex(_ d: Data) -> String { Insecure.SHA1.hash(data: d).map { String(format: "%02X", $0) }.joined() }

struct Found { let identity: SecIdentity; let cert: SecCertificate; let der: Data; let key: SecKey; let label: String }

// By the certificate's SHA-1 only: no label, tag or path is trusted for the lookup.
func findIdentity(_ thumbprint: String) -> Found? {
    let q: [String: Any] = [
        kSecClass as String: kSecClassIdentity,
        kSecReturnRef as String: true,
        kSecMatchLimit as String: kSecMatchLimitAll,
    ]
    var item: CFTypeRef?
    let st = SecItemCopyMatching(q as CFDictionary, &item)
    if st == errSecItemNotFound { return nil }
    guard st == errSecSuccess, let list = item as? [AnyObject] else { fail("could not list the keychain's identities", st) }
    for obj in list {
        let identity = obj as! SecIdentity
        var cert: SecCertificate?
        guard SecIdentityCopyCertificate(identity, &cert) == errSecSuccess, let c = cert else { continue }
        let der = SecCertificateCopyData(c) as Data
        guard sha1Hex(der) == thumbprint else { continue }
        var key: SecKey?
        let kst = SecIdentityCopyPrivateKey(identity, &key)
        guard kst == errSecSuccess, let k = key else { fail("the certificate is here but its private key is not", kst) }
        let label = (SecCertificateCopySubjectSummary(c) as String?) ?? ""
        return Found(identity: identity, cert: c, der: der, key: k, label: label)
    }
    return nil
}

func mustFind(_ thumbprint: String) -> Found {
    guard let f = findIdentity(thumbprint) else {
        fail("no certificate with thumbprint \(thumbprint) and its private key in this Mac's keychains")
    }
    return f
}

func count(_ cls: CFString, _ label: String) -> Int {
    let q: [String: Any] = [
        kSecClass as String: cls,
        kSecAttrLabel as String: label,
        kSecReturnAttributes as String: true,
        kSecMatchLimit as String: kSecMatchLimitAll,
    ]
    var item: CFTypeRef?
    let st = SecItemCopyMatching(q as CFDictionary, &item)
    if st == errSecItemNotFound { return 0 }
    guard st == errSecSuccess else { fail("could not count keychain items", st) }
    return (item as? [[String: Any]])?.count ?? 0
}

func itemsWithLabel(_ label: String) -> Int { count(kSecClassKey, label) + count(kSecClassCertificate, label) }

// SecItemDelete can remove only part of a pair in one call (seen 12/3/26), so delete until nothing is left, and check.
@discardableResult
func removeAll(_ label: String) -> Int {
    var removed = 0
    for _ in 0..<6 {
        let before = itemsWithLabel(label)
        if before == 0 { return removed }
        for cls in [kSecClassCertificate, kSecClassKey] {
            let q: [String: Any] = [kSecClass as String: cls, kSecAttrLabel as String: label]
            _ = SecItemDelete(q as CFDictionary)
        }
        removed += before - itemsWithLabel(label)
    }
    let left = itemsWithLabel(label)
    if left > 0 { fail("\(left) keychain item(s) labelled '\(label)' could not be removed") }
    return removed
}

// ---------- export checks (report only; whatever comes back is dropped) ----------

struct ExportResult { let extractable: String; let clear: String; let wrapped: String; var ok: Bool { extractable == "false" && clear.hasPrefix("refused") && wrapped.hasPrefix("refused") } }

func exportCheck(_ key: SecKey) -> ExportResult {
    var extractable = "unknown"
    if let a = SecKeyCopyAttributes(key) as? [String: Any], let v = a[kSecAttrIsExtractable as String] {
        extractable = ((v as? NSNumber)?.boolValue ?? true) ? "true" : "false"
    }
    var e: Unmanaged<CFError>?
    let clearData = SecKeyCopyExternalRepresentation(key, &e)
    let clear: String
    if clearData == nil { clear = "refused"; _ = e?.takeRetainedValue() } else { clear = "ALLOWED" }
    var params = SecItemImportExportKeyParameters()
    params.version = UInt32(SEC_KEY_IMPORT_EXPORT_PARAMS_VERSION)
    params.passphrase = Unmanaged.passRetained("throwaway-dummy-passphrase" as CFString as AnyObject)
    var data: CFData?
    let st = SecItemExport(key, .formatWrappedPKCS8, [], &params, &data)
    let wrapped = (st == errSecSuccess && data != nil) ? "ALLOWED" : "refused (\(st))"
    data = nil
    return ExportResult(extractable: extractable, clear: clear, wrapped: wrapped)
}

// ---------- DER, for the self-signed certificate ----------

func derLen(_ n: Int) -> [UInt8] {
    if n < 0x80 { return [UInt8(n)] }
    var b: [UInt8] = []
    var x = n
    while x > 0 { b.insert(UInt8(x & 0xff), at: 0); x >>= 8 }
    return [0x80 | UInt8(b.count)] + b
}
func tlv(_ tag: UInt8, _ content: [UInt8]) -> [UInt8] { [tag] + derLen(content.count) + content }
func seq(_ parts: [UInt8]...) -> [UInt8] { tlv(0x30, parts.flatMap { $0 }) }
func setOf(_ content: [UInt8]) -> [UInt8] { tlv(0x31, content) }
func integer(_ bytes: [UInt8]) -> [UInt8] {
    var b = bytes
    while b.count > 1 && b[0] == 0 && b[1] < 0x80 { b.removeFirst() }
    if b[0] >= 0x80 { b.insert(0, at: 0) }
    return tlv(0x02, b)
}
func bitString(_ bytes: [UInt8]) -> [UInt8] { tlv(0x03, [0x00] + bytes) }
let DER_NULL: [UInt8] = [0x05, 0x00]
let OID_SHA256_RSA: [UInt8] = [0x06, 0x09, 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0B]
let OID_RSA: [UInt8] = [0x06, 0x09, 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x01]
let OID_CN: [UInt8] = [0x06, 0x03, 0x55, 0x04, 0x03]
let OID_KEY_USAGE: [UInt8] = [0x06, 0x03, 0x55, 0x1D, 0x0F]

func name(_ cn: String) -> [UInt8] { seq(setOf(seq(OID_CN, tlv(0x0C, Array(cn.utf8))))) }

func derTime(_ d: Date) -> [UInt8] {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "UTC")!
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = TimeZone(identifier: "UTC")
    if cal.component(.year, from: d) < 2050 {
        f.dateFormat = "yyMMddHHmmss'Z'"
        return tlv(0x17, Array(f.string(from: d).utf8))   // UTCTime
    }
    f.dateFormat = "yyyyMMddHHmmss'Z'"
    return tlv(0x18, Array(f.string(from: d).utf8))       // GeneralizedTime
}

// ---------- verbs ----------

switch verb {

case "version":
    out("PROTOCOL", String(PROTOCOL))

case "make":
    guard let label = opt("--label"), !label.isEmpty, label.count <= 64 else { fail("make needs --label <text> (at most 64 characters)") }
    guard let days = Int(opt("--days") ?? "365"), days >= 1, days <= 397 else { fail("--days must be 1 to 397") }
    guard let outPath = opt("--out") else { fail("make needs --out <path for the public .cer>") }
    let test = flag("--test")
    if test && !label.hasPrefix(TEST_PREFIX) { fail("a --test label must start with '\(TEST_PREFIX)'") }
    if !test && label.hasPrefix(TEST_PREFIX) { fail("a real key's label may not start with '\(TEST_PREFIX)'") }
    if itemsWithLabel(label) > 0 { fail("the keychain already holds an item labelled '\(label)'; nothing was made") }
    if FileManager.default.fileExists(atPath: outPath) { fail("\(outPath) already exists; nothing was made") }

    func abort(_ msg: String, _ st: OSStatus? = nil) -> Never {
        removeAll(label)
        fail(msg + "; nothing was kept", st)
    }

    // 1. The key, inside the login keychain, permanent and not extractable (route C).
    let priv: [String: Any] = [
        kSecAttrIsPermanent as String: true,
        kSecAttrIsExtractable as String: false,
        kSecAttrIsSensitive as String: true,
        kSecAttrCanSign as String: true,
        kSecAttrLabel as String: label,
    ]
    let attrs: [String: Any] = [
        kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
        kSecAttrKeySizeInBits as String: 2048,
        kSecAttrLabel as String: label,
        kSecAttrIsExtractable as String: false,
        kSecAttrIsSensitive as String: true,
        kSecPrivateKeyAttrs as String: priv,
    ]
    var e: Unmanaged<CFError>?
    guard let key = SecKeyCreateRandomKey(attrs as CFDictionary, &e) else { abort("the key could not be made: \(cfErr(e))") }

    // 2. Prove it cannot leave before going on.
    let x = exportCheck(key)
    guard x.ok else { abort("this Mac did not make the key non-extractable (extractable \(x.extractable), clear export \(x.clear), wrapped export \(x.wrapped))") }

    // 3. The public key, as the certificate's subjectPublicKeyInfo.
    guard let pub = SecKeyCopyPublicKey(key), let pubDer = SecKeyCopyExternalRepresentation(pub, &e) as Data? else {
        abort("the public key could not be read: \(cfErr(e))")
    }
    let spki = seq(seq(OID_RSA, DER_NULL), bitString(Array(pubDer)))

    // 4. The certificate: X.509 v3, random positive serial, issuer = subject = CN=<label>, from 5 minutes ago for
    //    <days> days, sha256WithRSAEncryption, key usage digitalSignature (critical).
    var serial = [UInt8](repeating: 0, count: 16)
    guard SecRandomCopyBytes(kSecRandomDefault, serial.count, &serial) == errSecSuccess else { abort("no random bytes for the serial") }
    serial[0] = (serial[0] & 0x7F) | 0x40
    let now = Date()
    let notBefore = now.addingTimeInterval(-300)
    let notAfter = now.addingTimeInterval(Double(days) * 86400)
    let sigAlg = seq(OID_SHA256_RSA, DER_NULL)
    let keyUsage = seq(OID_KEY_USAGE, [0x01, 0x01, 0xFF], tlv(0x04, [0x03, 0x02, 0x07, 0x80]))
    let tbs = seq(
        tlv(0xA0, integer([0x02])),          // version 3
        integer(serial),
        sigAlg,
        name(label),                         // issuer
        seq(derTime(notBefore), derTime(notAfter)),
        name(label),                         // subject
        spki,
        tlv(0xA3, seq(keyUsage))
    )
    guard let sig = SecKeyCreateSignature(key, .rsaSignatureMessagePKCS1v15SHA256, Data(tbs) as CFData, &e) as Data? else {
        abort("the certificate could not be signed: \(cfErr(e))")
    }
    let der = Data(seq(tbs, sigAlg, bitString(Array(sig))))
    guard let cert = SecCertificateCreateWithData(nil, der as CFData) else { abort("macOS did not accept the certificate it was given") }

    // 5. The certificate into the login keychain beside its key, then found again the way every later verb finds it.
    let add: [String: Any] = [kSecClass as String: kSecClassCertificate, kSecValueRef as String: cert, kSecAttrLabel as String: label]
    let ast = SecItemAdd(add as CFDictionary, nil)
    guard ast == errSecSuccess else { abort("the certificate could not be added to the keychain", ast) }
    let thumbprint = sha1Hex(der)
    guard let found = findIdentity(thumbprint) else { abort("the new certificate and its key were not found together") }
    let again = exportCheck(found.key)
    guard again.ok else { abort("the key read back through its certificate is exportable") }

    // 6. The PUBLIC certificate to --out. If that fails the key and certificate stay: `cert` gives the same bytes.
    var cerPath = outPath
    do { try der.write(to: URL(fileURLWithPath: outPath), options: .withoutOverwriting) }
    catch { cerPath = "not written (\(error.localizedDescription)); use the cert verb" }

    out("THUMBPRINT", thumbprint)
    out("NOTAFTER", iso(notAfter))
    out("LABEL", label)
    out("CER", cerPath)
    out("EXTRACTABLE", "false")
    out("EXPORT", "refused")

case "cert":
    let f = mustFind(thumbprintArg())
    guard let na = SecCertificateCopyNotValidAfterDate(f.cert) as Date? else { fail("the certificate has no end date") }
    out("CERT", f.der.base64EncodedString())
    out("NOTAFTER", iso(na))
    out("PROTOCOL", String(PROTOCOL))

case "sign":
    let t = thumbprintArg()
    let alg: SecKeyAlgorithm
    switch opt("--alg") ?? "" {
    case "RS256": alg = .rsaSignatureMessagePKCS1v15SHA256
    case "PS256": alg = .rsaSignatureMessagePSSSHA256
    default: fail("--alg must be RS256 or PS256")
    }
    let raw = FileHandle.standardInput.readDataToEndOfFile()
    guard let text = String(data: raw, encoding: .ascii)?.trimmingCharacters(in: .whitespacesAndNewlines) else {
        fail("the text to sign is not ASCII")
    }
    // Only a JWT header and payload: two runs of [A-Za-z0-9_-] joined by one dot (the engine checks the same first).
    let parts = text.split(separator: ".", omittingEmptySubsequences: false)
    let allowed = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")
    guard parts.count == 2, parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy { allowed.contains($0) } }) else {
        fail("refusing to sign something that is not a JWT header and payload")
    }
    let f = mustFind(t)
    var e: Unmanaged<CFError>?
    guard let sig = SecKeyCreateSignature(f.key, alg, Data(text.utf8) as CFData, &e) as Data? else {
        fail("macOS did not sign with the flow writer's key: \(cfErr(e))")
    }
    out("SIG", sig.base64EncodedString())

case "export-check":
    let f = mustFind(thumbprintArg())
    let x = exportCheck(f.key)
    out("EXTRACTABLE", x.extractable)
    out("CLEAR_EXPORT", x.clear)
    out("WRAPPED_EXPORT", x.wrapped)

case "delete-test":
    let f = mustFind(thumbprintArg())
    guard f.label.hasPrefix(TEST_PREFIX) else { fail("delete-test removes TEST identities only; '\(f.label)' is not one") }
    let n = removeAll(f.label)
    out("DELETED", String(n))
    out("LEFT", String(itemsWithLabel(f.label)))

default:
    fail("unknown verb '\(verb)' (version, make, cert, sign, export-check, delete-test)")
}
