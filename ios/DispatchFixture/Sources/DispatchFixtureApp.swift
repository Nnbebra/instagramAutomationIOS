import SwiftUI

@main
struct DispatchFixtureApp: App {
    var body: some Scene {
        WindowGroup {
            DispatchFixtureView()
        }
    }
}

struct DispatchFixtureView: View {
    @State private var payload = ""
    @State private var actionState = "idle"
    @State private var confirmState = "idle"

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            Text("Dispatch Fixture")
                .font(.largeTitle.bold())

            TextField("Payload", text: $payload)
                .textFieldStyle(.roundedBorder)
                .accessibilityIdentifier("fixture-input")
                .accessibilityValue(payload)

            Button("Trigger action A") {
                actionState = "triggered"
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("fixture-action-trigger-a")

            Text("Action A: \(actionState)")
                .font(.body.monospaced())
                .accessibilityIdentifier("fixture-action-state")
                .accessibilityValue(actionState)

            Button("Confirm action B") {
                confirmState = actionState == "triggered" && !payload.isEmpty
                    ? "confirmed"
                    : "rejected"
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("fixture-confirm-action-b")

            Text("Action B: \(confirmState)")
                .font(.body.monospaced())
                .accessibilityIdentifier("fixture-confirm-state")
                .accessibilityValue(confirmState)

            Button("Reset") {
                payload = ""
                actionState = "idle"
                confirmState = "idle"
            }
            .accessibilityIdentifier("fixture-reset")
        }
        .padding(28)
    }
}
