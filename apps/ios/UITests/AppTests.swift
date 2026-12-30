import XCTest

/// Uses the app the way a person would, against the made-up server in server.py.
@MainActor
final class AppTests: XCTestCase {
    private let app = XCUIApplication()
    private let server = "http://localhost:3199"

    override nonisolated func setUpWithError() throws { continueAfterFailure = false }

    private func see(_ text: String, _ wait: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) {
        let found = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
        XCTAssertTrue(found.waitForExistence(timeout: wait), "“\(text)” isn’t on screen", file: file, line: line)
    }

    /// iOS offers to remember the password, on top of the app and at a time of its own choosing.
    private func uncover(_ element: XCUIElement) {
        let later = app.buttons["Not Now"]
        for _ in 0..<5 where !element.isHittable {
            if later.exists { later.tap() }
            Thread.sleep(forTimeInterval: 1)
        }
    }

    private func tap(_ name: String, file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons.matching(NSPredicate(format: "label == %@", name)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 30), "There’s no “\(name)”", file: file, line: line)
        uncover(button)
        button.tap()
    }

    /// The tabs are at the top of an iPad, outside of any tab bar.
    private func go(_ tab: String) {
        let button = app.tabBars.buttons[tab]
        if button.exists { button.tap() } else { tap(tab) }
    }

    private func write(_ text: String, in id: String) {
        let field = app.descendants(matching: .any).matching(identifier: id).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 30), "There’s no \(id)")
        for _ in 0..<3 where field.value(forKey: "hasKeyboardFocus") as? Bool != true {
            uncover(field)
            field.tap()
            Thread.sleep(forTimeInterval: 1)
        }
        field.typeText(text)
    }

    private func shot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    /// Reads or changes what the made-up server knows.
    @discardableResult
    private func tell(_ change: String = "{}") throws -> [String: Any] {
        var url = URLComponents(string: "\(server)/test")!
        url.queryItems = [URLQueryItem(name: "set", value: change)]
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url.url!)) as? [String: Any])
    }

    func testEverything() throws {
        try tell(#"{"appearance": "light"}"#)
        app.launch()

        write(server, in: "address")
        write("someone@example.com", in: "email")
        write("wrong\n", in: "password")
        see("Your email or password isn’t right.")
        shot("01-connect")
        write("made-up password\n", in: "password")
        see("Try asking")
        shot("02-home")
        write("monitoring", in: "search-box")
        see("1 match")
        shot("03-search")

        tap("Ask instead")
        see("plays your music")
        tap("Clear")
        write("How many homelab things have I not deployed?\n", in: "search-box")
        see("Thinking…")
        shot("thinking")
        see("2 homelab projects are confirmed undeployed.")
        shot("04-count")
        tap("Running 1")
        see("It was running when your homelab was last read.")

        tap("Clear")
        write("Mirrorbox is brilliant\n", in: "search-box")
        see("Saved for Mirrorbox")
        shot("05-opinion")
        tap("Undo")
        see("back to what it was")
        tap("Clear")
        write("Zorgblat is great\n", in: "search-box")
        see("Nothing saved is called")

        go("Library")
        see("5 items")
        shot("06-library")
        app.buttons.matching(NSPredicate(format: "label CONTAINS 'Hearthlog'")).firstMatch.tap()
        see("My take")
        tap("Love it")
        XCTAssertTrue(app.buttons["Undo"].firstMatch.waitForExistence(timeout: 30))
        shot("07-item")
        tap("Add a note")
        write("Draws the whole network", in: "note-text")
        tap("Save")
        see("Draws the whole network")
        shot("08-note")

        try tell(#"{"appearance": "dark"}"#)
        Thread.sleep(forTimeInterval: 2)
        shot("09-item-dark")
        app.navigationBars.buttons["Library"].tap()
        see("5 items")
        shot("10-library-dark")

        // Nothing is lost while the server is away.
        try tell(#"{"down": true}"#)
        tap("Save something")
        write("An idea without a connection", in: "capture-text")
        shot("11-capture-dark")
        tap("Save")
        see("1 waiting to be saved")
        shot("12-waiting-dark")
        try tell(#"{"down": false}"#)
        XCUIDevice.shared.press(.home)
        app.activate()
        for _ in 0..<60 where app.staticTexts["1 waiting to be saved"].exists || app.buttons["1 waiting to be saved"].exists {
            Thread.sleep(forTimeInterval: 1)
        }
        let state = try tell()
        XCTAssertEqual(state["saved"] as? [String], ["An idea without a connection"])

        go("Search")
        shot("13-search-dark")
        go("Organise")
        see("1 still to organise")
        shot("14-organise-dark")

        // Signed in the next time it's opened.
        app.terminate()
        app.launch()
        see("Try asking")

        // And from another app's share button.
        go("Library")
        app.buttons.matching(NSPredicate(format: "label CONTAINS 'Snapfold'")).firstMatch.tap()
        see("My take")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Share'")).firstMatch.tap()
        let target = app.cells.matching(NSPredicate(format: "label CONTAINS 'DenAtlas'")).firstMatch
        XCTAssertTrue(target.waitForExistence(timeout: 30), "DenAtlas isn’t in the share sheet")
        shot("15-share-sheet")
        target.tap()
        see("Why are you saving it?")
        shot("16-share")
        tap("Save")
        Thread.sleep(forTimeInterval: 5)
        let after = try tell()
        XCTAssertEqual((after["saved"] as? [String])?.last, "https://github.com/demo-lab/snapfold")
        // Once by hand, and once for each time the app or the share sheet opened.
        XCTAssertLessThanOrEqual(after["sign-ins"] as? Int ?? 99, 3)
    }
}
