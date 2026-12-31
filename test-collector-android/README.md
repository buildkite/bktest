# Buildkite Collectors for Android (Beta)

Official [Buildkite Test Analytics](https://buildkite.com/test-analytics) collectors for Android ✨

📦 **Supported CI systems:** Buildkite, GitHub Actions, CircleCI, and others via
the `BUILDKITE_ANALYTICS_*` environment variables.

## 👉 Installing

### Step 1 - Retrieve API Token

[Create a test suite](https://buildkite.com/docs/test-analytics), and retrieve the API token. We'll
refer to this as `API Token` from here on.

### Step 2 - Environment Variable

Create an environment variable with the key `BUILDKITE_ANALYTICS_TOKEN` and value of
your `API Token`. This will need to be on your CI server, if running the BuildKite collector via CI,
or otherwise on your local machine.

### Step 3 - Unit Test Collector

See a [working Android JVM unit test example](https://github.com/buildkite/bktest-examples/tree/main/android#readme).

In your app-level build.gradle.kts, add the following plugin:

```
plugins {
    id("com.buildkite.test-collector-android.unit-test-collector-plugin").version("0.5.0")
}
```

That's it!

### Step 4 - Instrumented Test Collector

In your app-level build.gradle.kts file,

Add the following dependency:

```
androidTestImplementation("com.buildkite.test-collector-android:instrumented-test-collector:0.5.0")
```

Again, in your app-level build.gradle.kts file, instruct Gradle to use your test collector and pass analytics token argument:

```
android {
    ...
    
    defaultConfig {
        ...
        
        testInstrumentationRunnerArguments["listener"] = "com.buildkite.test.collector.android.InstrumentedTestCollector"
        testInstrumentationRunnerArguments["BUILDKITE_ANALYTICS_TOKEN"] = System.getenv("BUILDKITE_ANALYTICS_TOKEN")
    }
}    
```

Note: This test collector uploads test data via the device under test. Make sure your Android device/emulator has network access.

### Step 5 (Optional) - Passing CI Environment Variables

The only required environment variable is the analytics token, but if you're using one of the supported CI platforms, 
you can pass extra information to the test-collector to enrich the reports. These include commit messages, branch names, build numbers, etc.

For detailed instructions on setting up environment variables for different CI platforms, see the [CI Environment Variables Setup](CI_CONFIGURATION.md) document.

## Test failure markers

Set `BUILDKITE_PROGRAM_STATUS=true` or `1` on the Gradle host to print an OSC 7501
error beside each failed test's name. Each failed attempt gets its own marker,
even if a retry passes. The plugin nests failures under the current `bktest`
invocation so they take precedence over its summary without affecting other runs.
`BKTEST_PROGRAM_STATUS_PARENT_ID` must contain `bktest/run`, `bktest/pool/run`,
`bktest/pool/exec` or `bktest/pool/consume` followed by `/` and exactly 32
lowercase hexadecimal characters. Otherwise, the markers stand alone.

Set `BUILDKITE_PROGRAM_STATUS=false` or `0` to disable markers. Without a boolean override, the plugin only
reports outside CI and Buildkite when the JVM detects a console and `TERM` isn't
`dumb`. Gradle daemons often have no console.

Unit tests need only the configured plugin from step 3. For connected Android
tests, use both collectors and add this to the app's `build.gradle.kts`:

```kotlin
android.defaultConfig {
    testInstrumentationRunnerArguments.putAll(buildkiteTestAnalytics.programStatusArguments)
}
```

When enabled, the plugin passes a run ID to instrumentation. The device listener
writes one file containing the class and method per failed execution to
`additionalTestOutputDir`. Keep `android.enableAdditionalTestOutput` enabled
(the default in Android Gradle Plugin 8.2.2). After `connectedDebugAndroidTest`
or another connected variant finishes, a Gradle finalizer reads that run's files
from `build/outputs/connected_android_test_additional_output` and prints the
markers on host stderr. Running instrumentation directly with `adb` skips this step.

## 🏷 Tags

[Tags](https://buildkite.com/docs/test-engine/test-suites/tags) are key-value pairs that add dimensions to your test execution metadata, allowing you to filter, aggregate, and compare results in Test Engine.

### Upload-level tags

Upload-level tags apply to **all** test executions in an upload. You can set them via an environment variable or programmatically.

#### Environment variable

Set `BUILDKITE_ANALYTICS_TAGS` to a JSON object:

```bash
export BUILDKITE_ANALYTICS_TAGS='{"environment":"production","language.name":"kotlin"}'
```

For instrumented tests, pass it through `testInstrumentationRunnerArguments`:

```kotlin
testInstrumentationRunnerArguments["BUILDKITE_ANALYTICS_TAGS"] = System.getenv("BUILDKITE_ANALYTICS_TAGS")
```

#### Gradle DSL (unit tests)

In your `build.gradle.kts`:

```kotlin
buildkiteTestAnalytics {
    tags["environment"] = "production"
    tags["language.name"] = "kotlin"
}
```

#### Programmatic API (instrumented tests)

Before tests run (e.g., in a custom `Application` or test setup):

```kotlin
BuildkiteTestCollector.configure(
    uploadTags = mapOf("environment" to "production", "language.name" to "kotlin")
)
```

When both programmatic and environment variable tags are provided, the environment variable values take precedence on key collision.

### Test splitting (unit tests)

The unit-test collector sends `run_env.test_runner = "gradle"` and each result's
`outermost_descriptor_class_name`. Test Engine derives `test.selector.primary`
from these facts so bktec's custom runner can match classes to timing history.
No test code changes are needed.

Nested classes and JUnit 4 suite members use the outermost class Gradle ran,
matching its `--tests` filter. Binary class names keep any `$`; the collector
omits the class fact when no descriptor has a non-blank class name. Scope and
name stay unchanged. Each method contributes to its class or suite's total
duration. An explicit execution-level `test.selector.primary` tag overrides the
derived selector in Test Engine.

Timings come from completed Gradle results, so overlapping forks keep their own
durations. Timestamps and durations are uploaded in seconds. This does not add
method-level splitting. The instrumented collector sends neither fact.

### Execution-level tags (instrumented tests)

Tag individual test executions during the test:

```kotlin
import com.buildkite.test.collector.android.BuildkiteExecutionTags

@Test
fun checkoutFlowWorks() {
    BuildkiteExecutionTags.tagExecution("feature", "checkout")
    BuildkiteExecutionTags.tagExecution("user_type", "premium")
    // ... test code
}
```

### Tag constraints

- Up to 10 tags per upload and 10 per execution
- Keys must start with a letter, contain only letters, numbers, underscores, hyphens, and periods, and be less than 64 bytes
- Values must not be blank and be less than 128 bytes

For more information, see the [Tags documentation](https://buildkite.com/docs/test-engine/test-suites/tags).

## 🔍 Debugging

To enable debugging output, create and set `BUILDKITE_ANALYTICS_DEBUG_ENABLED` environment variable to `true` on your test environment (CI server or local machine).

For instrumented tests debugging, access the variable using `buildConfigField` and pass it through your `MyTestCollector` class. Refer the [example project](https://github.com/buildkite/test-collector-android/blob/main/example/) for implementation.

## ⚒ Developing

The Android test collector is separated into two parts - one for instrumented tests, and another for
unit tests.

Both parts upload tests via a common java library. See `collector/test-data-uploader`

#### Instrumented Tests

Instrumented tests run on an Android device, and gradle affords us the opportunity to
pass `testInstrumentationRunnerArguments` to the test runner. We take advantage of this to pass our
own custom test listener. This listener observes test runs, and calls our test uploader to publish
results.

This listener is provided to the user as an Android library.
See `collector/instrumented-test-collector`

At minimum, the test listener requires an API token in order to publish results to Buildkite's
servers.

Since the 'environment' is the app's process / Android device, we can't simply
call `System.getEnv()` to reach environment variables. Instead, we have to pass env vars through
from the CI/local machine, to the app's process, via `BuildConfig`. And, since the env vars live on
the end-user's CI/local machine, we have to ask them to generate the `BuildConfig` from within their
own app's `build.gradle`, and then pass the config to their own subclass of the test listener. They
then instruct gradle to use this test listener, which now has access to their `BuildConfig`, and
most importantly, their API token.

#### Unit Tests

There's no equivalent `testInstrumentationRunnerArguments` flag for unit tests - these run on the
CI/local machine, rather than the Android device. JUnit doesn't seem to offer any way to set a
global test runner / test listener - instead, we'd need to ask the user to annotate each unit test
with `@RunWith(OurTestCollector::class)`. This is rather onerous for the end user. So, instead of
using a JUnit test listener, we hook into the Gradle testing APIs, and add a test listener via
Gradle.

This listener is provided to the user as a Gradle plugin.
See `collector/unit-test-collector`

Note that there is no equivalent gradle API for instrumented tests, hence the two separate
approaches.

Fortunately, since unit tests run on the CI/local machine, our Gradle plugin has direct access to
environment variables, so no additional config is required.

#### Access Snapshots

To access and test the published snapshots, add the below repository configuration inside `repositories` block, and append the dependency versions with `-SNAPSHOT`:

```
maven {
    url = uri("https://central.sonatype.com/repository/maven-snapshots/")
}
```

The snapshots can be found [here](https://central.sonatype.com/repository/maven-snapshots/com/buildkite/).

---

Useful resources for developing collectors include
the [Buildkite Test Analytics docs](https://buildkite.com/docs/test-analytics).

## 👩‍💻 Contributing

Please refer the contribution guide [here](CONTRIBUTING.md). 
Bug reports and pull requests are welcome on GitHub at https://github.com/buildkite/test-collector-android

## 🚀 Releasing

See the monorepo's [collector release guide](../RELEASING.md#android-maven-central).

## 📜 License

See [LICENSE.MD](/LICENSE.MD)
