// Asks macOS to verify the device owner: Touch ID, Apple Watch, or the Mac's login password.
// Usage: mac-auth --check          -> prints "biometrics" or "password", exit 0; exit 2 if unavailable
//        mac-auth "<reason>"       -> exit 0 verified, 1 cancelled, 3 other failure (message on stderr)
import Foundation
import LocalAuthentication

let args = CommandLine.arguments
let context = LAContext()
var error: NSError?

guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
  FileHandle.standardError.write((error?.localizedDescription ?? "unavailable").data(using: .utf8)!)
  exit(2)
}

if args.count > 1 && args[1] == "--check" {
  print(context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) ? "biometrics" : "password")
  exit(0)
}

let reason = args.count > 1 ? args[1] : "unlock your verification codes"
context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, err in
  if ok { exit(0) }
  let code = (err as? LAError)?.code
  if code == .userCancel || code == .appCancel || code == .systemCancel {
    FileHandle.standardError.write("cancelled (LAError \(code!.rawValue))".data(using: .utf8)!)
    exit(1)
  }
  FileHandle.standardError.write((err?.localizedDescription ?? "failed").data(using: .utf8)!)
  exit(3)
}
dispatchMain()
