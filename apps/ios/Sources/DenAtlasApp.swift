import SwiftUI

@main
struct DenAtlasApp: App {
    @StateObject private var state = AppState()

    var body: some Scene {
        WindowGroup {
            Group {
                if state.isSignedIn {
                    MainTabView()
                        .environmentObject(state)
                } else {
                    ConnectView()
                        .environmentObject(state)
                }
            }
            .onOpenURL { url in
                state.handleIncomingURL(url)
            }
        }
    }
}

struct MainTabView: View {
    @EnvironmentObject private var state: AppState
    @State private var showSettings = false

    var body: some View {
        TabView {
            AskView(showSettings: $showSettings)
                .tabItem {
                    Label("Search", systemImage: "magnifyingglass")
                }

            LibraryView(showSettings: $showSettings)
                .tabItem {
                    Label("Library", systemImage: "books.vertical")
                }

            OrganiseView(showSettings: $showSettings)
                .tabItem {
                    Label("Organise", systemImage: "wand.and.stars")
                }
        }
        .sheet(isPresented: $state.showCaptureSheet) {
            CaptureSheet()
                .environmentObject(state)
        }
        .sheet(isPresented: $showSettings) {
            SettingsSheet()
                .environmentObject(state)
        }
    }
}
