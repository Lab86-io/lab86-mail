import XCTest

final class Lab86MailUITests: XCTestCase {
    @MainActor
    func testCompactSidebarTapGlideAndHold() throws {
        let app = XCUIApplication()
        app.launch()
        let navigation = app.buttons["Open navigation"]
        guard navigation.waitForExistence(timeout: 8) else {
            throw XCTSkip("Requires a signed-in compact-width session.")
        }

        let home = app.buttons["sidebar.primary.today"]
        let inbox = app.buttons["sidebar.primary.mail"]
        navigation.tap()
        XCTAssertTrue(inbox.waitForExistence(timeout: 3))
        inbox.tap()
        XCTAssertTrue(navigation.waitForExistence(timeout: 3))
        navigation.tap()
        XCTAssertTrue(inbox.waitForExistence(timeout: 3))
        XCTAssertTrue(inbox.isSelected)

        // A stationary hold leaves the drawer open. A deliberate glide
        // commits exactly the destination beneath the lift.
        home.press(forDuration: 0.7)
        XCTAssertTrue(inbox.isSelected)
        inbox.press(forDuration: 0.36, thenDragTo: home, withVelocity: .fast, thenHoldForDuration: 0.1)
        XCTAssertTrue(navigation.waitForExistence(timeout: 3))
        navigation.tap()
        XCTAssertTrue(home.waitForExistence(timeout: 3))
        XCTAssertTrue(home.isSelected)

        // Glide from the icon before the long-press threshold, including
        // when the list is tall enough to scroll.
        let icon = CGVector(dx: 0.09, dy: 0.5)
        home.coordinate(withNormalizedOffset: icon).press(
            forDuration: 0.04, thenDragTo: inbox.coordinate(withNormalizedOffset: icon)
        )
        XCTAssertTrue(navigation.waitForExistence(timeout: 3))
        navigation.tap()
        XCTAssertTrue(inbox.waitForExistence(timeout: 3))
        XCTAssertTrue(inbox.isSelected)

        // Drag upward, in the direction that would normally scroll the
        // sidebar. Finish beyond the icon column without moving the list.
        let initialY = home.frame.midY
        inbox.coordinate(withNormalizedOffset: icon).press(
            forDuration: 0.04,
            thenDragTo: home.coordinate(withNormalizedOffset: CGVector(dx: 0.19, dy: 0.5)),
            withVelocity: .fast, thenHoldForDuration: 0.12
        )
        XCTAssertTrue(navigation.waitForExistence(timeout: 3))
        navigation.tap()
        XCTAssertTrue(home.waitForExistence(timeout: 3))
        XCTAssertTrue(home.isSelected)
        XCTAssertEqual(home.frame.midY, initialY, accuracy: 2)
    }

    @MainActor
    func testLaunchesIntoConfigurationOrAuthenticationBoundary() {
        let app = XCUIApplication()
        app.launch()

        let navigationButton = app.buttons["Open navigation"]
        if navigationButton.waitForExistence(timeout: 10) {
            navigationButton.tap()
            XCTAssertTrue(app.staticTexts["Brief"].waitForExistence(timeout: 3))
            XCTAssertTrue(app.staticTexts["Areas"].exists)

            let screenshot = XCTAttachment(screenshot: app.screenshot())
            screenshot.name = "Authenticated navigation overlay"
            screenshot.lifetime = .keepAlways
            add(screenshot)

            // Source-list selection must actually navigate: tapping Tasks
            // closes the navigation layer and shows the board (titled by the
            // active board's name, so assert on the board switcher). Rows are
            // queried as buttons — page content can carry same-named text.
            app.buttons["Tasks"].firstMatch.tap()
            XCTAssertTrue(app.buttons["Boards"].waitForExistence(timeout: 5))

            app.buttons["Open navigation"].tap()
            XCTAssertTrue(app.buttons["Calendar"].firstMatch.waitForExistence(timeout: 3))
            app.buttons["Calendar"].firstMatch.tap()
            // The calendar titles itself with the visible month; assert on its
            // own affordance instead of a fixed bar title.
            XCTAssertTrue(app.buttons["New event"].waitForExistence(timeout: 5))

            // The floating create button offers one door for a question or
            // something to hold, plus compose.
            let createButton = app.buttons["Ask or hold, write an email, or make a file"]
            XCTAssertTrue(createButton.waitForExistence(timeout: 3))
            createButton.tap()
            let askOrHold = app.buttons["Ask or hold"]
            XCTAssertTrue(askOrHold.waitForExistence(timeout: 3))
            askOrHold.tap()
            XCTAssertTrue(app.textFields["Ask Albatross"].waitForExistence(timeout: 5))

            let chatScreenshot = XCTAttachment(screenshot: app.screenshot())
            chatScreenshot.name = "Ask or hold conversation"
            chatScreenshot.lifetime = .keepAlways
            add(chatScreenshot)

            // Continue across the remaining root and sheet domains using the
            // same authenticated, server-backed launch. These checks avoid
            // destructive actions while proving each destination really
            // renders on the physical-device acceptance path.
            app.buttons["Open navigation"].tap()
            XCTAssertTrue(app.buttons["Areas"].firstMatch.waitForExistence(timeout: 3))
            app.buttons["Areas"].firstMatch.tap()
            XCTAssertTrue(app.navigationBars["Areas"].waitForExistence(timeout: 5))

            app.buttons["Open navigation"].tap()
            XCTAssertTrue(app.buttons["All"].firstMatch.waitForExistence(timeout: 3))
            app.buttons["All"].firstMatch.tap()
            XCTAssertTrue(app.navigationBars["Inbox"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.searchFields["Search this inbox"].exists)

            // Activity is one of the tools of the sidebar.
            app.buttons["Open navigation"].tap()
            XCTAssertTrue(app.buttons["More tools"].waitForExistence(timeout: 3))
            app.buttons["More tools"].tap()
            let activityButton = app.buttons["Activity"].firstMatch
            XCTAssertTrue(activityButton.waitForExistence(timeout: 3))
            activityButton.tap()
            XCTAssertTrue(app.navigationBars["Activity"].waitForExistence(timeout: 5))
            app.buttons["Done"].tap()

            app.buttons["Open navigation"].tap()
            XCTAssertTrue(app.buttons["Settings"].waitForExistence(timeout: 3))
            app.buttons["Settings"].tap()
            XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["Sending"].exists)

            let settingsScreenshot = XCTAttachment(screenshot: app.screenshot())
            settingsScreenshot.name = "Authenticated settings"
            settingsScreenshot.lifetime = .keepAlways
            add(settingsScreenshot)
        } else if app.staticTexts["Bring your inbox"].waitForExistence(timeout: 3) {
            XCTAssertTrue(app.buttons["Connect Gmail"].exists)
            XCTAssertTrue(app.buttons["Connect Microsoft"].exists)
            let skipButton = app.buttons["Skip for now"]
            XCTAssertTrue(skipButton.exists)

            let screenshot = XCTAttachment(screenshot: app.screenshot())
            screenshot.name = "Mailbox onboarding boundary"
            screenshot.lifetime = .keepAlways
            add(screenshot)

            skipButton.tap()
            XCTAssertTrue(app.buttons["Open navigation"].waitForExistence(timeout: 5))
        } else {
            XCTAssertTrue(app.navigationBars["Albatross"].waitForExistence(timeout: 10))
        }
    }
}
