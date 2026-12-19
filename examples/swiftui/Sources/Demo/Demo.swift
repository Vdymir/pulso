import SwiftUI
import Pulso
@main struct Demo: App {
  let client = try! Pulso(publicKey: "pk_demo", endpoint: URL(string:"https://example.invalid")!)
  @Environment(\.scenePhase) var phase
  var body: some Scene {
    WindowGroup {
      Button("Send demo event") {
        Task {
          await client.track("demo_tap")
          await client.flush()
        }
      }.padding().task {
        await client.collectNativeCrashes()
        await client.screen("Home")
      }
    }.onChange(of:phase) { value in
      if value == .background { Task { await client.background() } }
    }
  }
}
