import SwiftUI
import Pulso
@main struct Demo: App {
  let client = try! Pulso(
    publicKey: "pk_demo", endpoint: URL(string:"https://example.invalid")!,
    deployment: PulsoDeployment(releaseId: "demo-1.0.0", environment: "development"))
  @Environment(\.scenePhase) var phase
  @State var survey: PulsoSurvey?
  var body: some Scene {
    WindowGroup {
      VStack(spacing: 12) {
        Button("Send demo event") {
          Task {
            await client.track("demo_tap")
            await client.flush()
          }
        }
        // Opens the survey whose trigger is this event in a ready-made sheet.
        Button("Complete checkout") { Task { await client.track("checkout_completed") } }
        // Or show a survey without a trigger yourself.
        Button("Give feedback") { Task { survey = await client.surveys().first { $0.trigger == nil } } }
      }.padding().pulsoSurveys(client).pulsoSurvey(item: $survey, client: client).onOpenURL { url in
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
