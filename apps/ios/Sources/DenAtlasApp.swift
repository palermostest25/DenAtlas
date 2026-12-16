import SwiftUI

@main
struct DenAtlasApp: App {
    @StateObject private var state = AppState()

    var body: some Scene {
        WindowGroup {
            if state.isSignedIn {
                MainTabView()
                    .environmentObject(state)
            } else {
                ConnectView()
                    .environmentObject(state)
            }
        }
    }
}

struct MainTabView: View {
    @EnvironmentObject private var state: AppState
    @State private var showCapture = false
    @State private var showSettings = false

    var body: some View {
        TabView {
            AskView(showCapture: $showCapture, showSettings: $showSettings)
                .tabItem {
                    Label("Ask AI", systemImage: "sparkles")
                }

            LibraryView(showCapture: $showCapture, showSettings: $showSettings)
                .tabItem {
                    Label("Library", systemImage: "books.vertical")
                }

            OrganiseView(showSettings: $showSettings)
                .tabItem {
                    Label("Organise", systemImage: "wand.and.stars")
                }
        }
        .sheet(isPresented: $showCapture) {
            CaptureSheet()
                .environmentObject(state)
        }
        .sheet(isPresented: $showSettings) {
            SettingsSheet()
                .environmentObject(state)
        }
    }
}
