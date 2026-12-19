import MaclovingOnboarding
import SwiftUI

@OnboardingBuilder
func onboardingPages() -> [OnboardingPage] {
    OnboardingPage.welcome(
        title: "Welcome to WebGrade",
        message: "Enter a website. Simulated visitors of different ages, countries and abilities look around it, and you get a graded report.",
        items: [
            OnboardingItem(symbol: "person.2", title: "Fifty visitors, no instructions", detail: "Each one decides where to click, what to read and when to leave."),
            OnboardingItem(symbol: "hand.raised", title: "Nothing is submitted", detail: "Visitors can fill in forms. WebGrade stops them before they send, buy or sign up."),
        ]
    )
    OnboardingPage.features(
        title: "Before your first test",
        symbol: OnboardingSymbol("key"),
        items: [
            OnboardingItem(symbol: "key", title: "Add your Anthropic API key", detail: "Claude plays the visitors. Paste a key in Settings; it’s kept in your Mac’s keychain."),
            OnboardingItem(symbol: "dollarsign.circle", title: "You pay Anthropic directly", detail: "WebGrade shows an estimate first and pauses at the limit you set."),
            OnboardingItem(symbol: "photo", title: "Screenshots go to Anthropic", detail: "Claude sees the pages that visitors see. Reports are stored on this Mac."),
        ]
    )
    OnboardingPage.done(
        title: "Ready",
        message: "Start with ten visitors. Treat what they find as problems to check, and ask real people before big decisions.",
        finishTitle: "Start"
    )
}
