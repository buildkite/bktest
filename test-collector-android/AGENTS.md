# test-collector-android

Android collector, published to Maven Central as three modules under `collector/`:

- **test-data-uploader**: a pure Kotlin/JVM library with the models (`TestData`, `RunEnvironment`), the Retrofit/OkHttp upload client and tracing (`TestObserver`). The other two modules depend on it.
- **unit-test-collector**: a Gradle plugin (`UnitTestCollectorPlugin`) that collects unit test results through Gradle's test listener API.
- **instrumented-test-collector**: an Android library providing a JUnit `RunListener` (`InstrumentedTestCollector`) for on-device tests.

`example/` is a sample app for manually testing the instrumented collector on a device.

## Setup, test and lint

Run from this directory with JDK 17 and the Android SDK 34; `.agents/setup` installs both in an orb.

- **CI checks**: `support/scripts/lint` (detekt), then `support/scripts/sdk-unit-tests`. Gradle's daemon sometimes crashes in containers; rerun once before investigating.
- **One module or test**: `./gradlew :collector:test-data-uploader:test --tests "com.buildkite.test.collector.android.models.RunEnvironmentTest"`.
- **Format**: `support/scripts/lint -F`.
- Instrumented tests need a device or emulator, which orbs don't have.

## Conventions

- When bumping the version, update both `VERSION_NAME` in `gradle.properties`, which keeps its `-SNAPSHOT` suffix, and `RunEnvironment.VERSION_NAME`, which doesn't; the release pipeline checks that they match the tag.
- The Android library module targets Java 8 and the JVM modules Java 17; keep code in `instrumented-test-collector` Java 8 compatible.
