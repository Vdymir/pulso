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
      }.padding().onOpenURL { url in
        if let campaign = PulsoCampaign(url: url) {
          Task { await client.trackCampaign(campaign) }
        }
      }.task {
        await client.collectNativeCrashes()
        await client.screen("Home")
        await client.setTracePropagationTargets(["https://example.invalid"])
        let load = await client.startScreenLoad("Home")
        let request = await client.startRequest("GET", url: URL(string: "https://example.invalid/items")!, parent: load)
        var urlRequest = URLRequest(url: URL(string: "https://example.invalid/items")!)
        request.apply(to: &urlRequest)
        let status = ((try? await URLSession.shared.data(for: urlRequest))?.1 as? HTTPURLResponse)?.statusCode ?? 0
        await request.end(status: status)
        await load.end()
        await client.markAppReady()
      }
    }.onChange(of:phase) { value in
      if value == .background { Task { await client.background() } }
    }
  }
}
