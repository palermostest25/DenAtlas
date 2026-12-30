import SwiftUI

let reactions = ["love", "like", "meh", "dislike"]
let statuses = ["running", "stopped", "removed", "undeployed", "unknown"]

func reactionName(_ value: String) -> String {
    switch value {
    case "love": "Love it"
    case "like": "Like it"
    case "meh": "Meh"
    case "dislike": "Dislike"
    default: "Mixed"
    }
}

func reactionIcon(_ value: String) -> String {
    switch value {
    case "love": "heart.fill"
    case "like": "hand.thumbsup.fill"
    case "meh": "minus.circle.fill"
    case "dislike": "hand.thumbsdown.fill"
    default: "circle.lefthalf.filled"
    }
}

func statusName(_ value: String) -> String {
    switch value {
    case "running": "Running"
    case "stopped": "Stopped"
    case "removed": "Removed"
    case "undeployed": "Not deployed"
    default: "Unknown"
    }
}

func statusReason(_ value: String) -> String {
    switch value {
    case "seen_running": "It was running when your homelab was last read."
    case "seen_stopped": "It’s installed, but wasn’t running when last read."
    case "seen_removed": "It was deployed before, and has been removed."
    case "you_said": "You said it isn’t deployed."
    case "not_there": "It isn’t in that service’s inventory."
    case "stale": "It was there before, but that service hasn’t been read lately."
    case "conflict": "You said it isn’t deployed, but it was seen at home."
    default: "Nothing says whether it’s deployed."
    }
}

func ago(_ date: Date?) -> String? {
    guard let date else { return nil }
    return -date.timeIntervalSinceNow < 60 ? "just now" : date.formatted(.relative(presentation: .named))
}

func line(_ parts: String?...) -> String {
    parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
}

struct StatusDot: View {
    let status: String

    private var color: Color? {
        switch status {
        case "running": .green
        case "stopped": .orange
        case "removed": .red
        case "undeployed": .blue
        default: nil
        }
    }

    var body: some View {
        // Told apart by shape as well, not only by colour.
        Image(systemName: color == nil ? "circle" : "circle.fill")
            .font(.system(size: 9, weight: .bold))
            .foregroundStyle(color ?? .secondary)
            .accessibilityHidden(true)
    }
}

struct StandingView: View {
    let standing: Standing

    var body: some View {
        HStack(spacing: 6) {
            StatusDot(status: standing.status)
            Text(statusName(standing.status)).fontWeight(.medium)
        }
    }
}

/// ShareLink's menu is squashed against the top of an iPad, so this one is in the middle.
@MainActor func share(_ link: URL) {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    guard var top = scenes.first(where: { $0.activationState == .foregroundActive })?.keyWindow?.rootViewController else { return }
    while let next = top.presentedViewController { top = next }
    let menu = UIActivityViewController(activityItems: [link], applicationActivities: nil)
    if let popover = menu.popoverPresentationController {
        popover.sourceView = top.view
        popover.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 0, height: 0)
        popover.permittedArrowDirections = []
    }
    top.present(menu, animated: true)
}

struct Verdict: View {
    let value: String

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: reactionIcon(value)).imageScale(.small)
            Text(reactionName(value))
        }
        .font(.caption2.weight(.medium))
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(.tint.opacity(0.16), in: .capsule)
        .fixedSize()
    }
}

struct Chip: View {
    let title: String
    var icon: String?
    var status: String?
    let on: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if let status { StatusDot(status: status) }
                if let icon { Image(systemName: icon).imageScale(.small) }
                Text(title)
            }
            .font(.subheadline.weight(on ? .semibold : .regular))
            .padding(.horizontal, 12)
            .frame(minHeight: 34)
            .background(on ? AnyShapeStyle(.tint.opacity(0.2)) : AnyShapeStyle(.fill.tertiary), in: .capsule)
            .overlay { if on { Capsule().strokeBorder(.tint, lineWidth: 1) } }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// Wraps onto the next line, like words do.
struct Flow: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let places = place(subviews, in: proposal.width ?? .infinity)
        return CGSize(width: places.map(\.maxX).max() ?? 0, height: places.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, rect) in zip(subviews, place(subviews, in: bounds.width)) {
            view.place(at: CGPoint(x: bounds.minX + rect.minX, y: bounds.minY + rect.minY), proposal: ProposedViewSize(rect.size))
        }
    }

    private func place(_ views: Subviews, in width: CGFloat) -> [CGRect] {
        var at = CGPoint.zero
        var tallest: CGFloat = 0
        return views.map { view in
            let natural = view.sizeThatFits(.unspecified)
            let size = natural.width > width ? view.sizeThatFits(ProposedViewSize(width: width, height: nil)) : natural
            if at.x > 0, at.x + size.width > width {
                at = CGPoint(x: 0, y: at.y + tallest + spacing)
                tallest = 0
            }
            defer {
                at.x += size.width + spacing
                tallest = max(tallest, size.height)
            }
            return CGRect(origin: at, size: size)
        }
    }
}

/// One thing you said, with what it was about and when.
struct SaidRow: View {
    let said: Said

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !said.words.isBlank { Text("“\(said.words)”").italic() }
            Flow {
                if let value = said.value { Verdict(value: value) }
                Text(line(said.scope, said.versus.map { "over \($0)" }, state, ago(said.createdAt)))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 3)
            }
        }
    }

    private var state: String? {
        switch said.state {
        case "undone": "undone"
        case "cleared": "cleared"
        case "review": "needs review in Settings on the web"
        default: nil
        }
    }
}

/// A saved item in a list. Tapping it opens everything about it.
struct RecordRow: View {
    let record: AtlasRecord
    @Environment(\.openURL) private var openURL

    var body: some View {
        NavigationLink(value: record.id) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline) {
                    Text(record.title).font(.headline).lineLimit(2)
                    Spacer(minLength: 4)
                    if let verdict = record.verdict { Verdict(value: verdict) }
                }
                if let about = record.about { Text(about).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
                if let words = record.words { Text("“\(words)”").font(.subheadline).italic().lineLimit(1) }
                Text(line(record.kind, record.source, hostName(record.link))).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            .padding(.vertical, 2)
        }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            if let link = record.link {
                Button("Open", systemImage: "safari") { openURL(link) }.tint(.accentColor)
            }
        }
        .contextMenu {
            if let link = record.link {
                Button("Open \(hostName(link) ?? "link")", systemImage: "safari") { openURL(link) }
                Button("Share", systemImage: "square.and.arrow.up") { share(link) }
            }
        }
    }
}

extension View {
    /// What every tab has at the top.
    func atlasToolbar(settings: Binding<Bool>, state: AppState) -> some View {
        toolbar {
            ToolbarItem(placement: .topBarLeading) { Button("Settings", systemImage: "gearshape") { settings.wrappedValue = true } }
            ToolbarItem(placement: .topBarTrailing) { Button("Save something", systemImage: "plus") { state.capture = CaptureDraft() } }
        }
    }
}
