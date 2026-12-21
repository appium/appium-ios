# Client examples

The plugin is driven with ordinary Appium clients. Start the server with `appium --use-plugins=detox-xcuitest`, create an
XCUITest session on a **simulator** with the `appium:detox` capability, switch to the `DETOX` context, and use the usual calls.
The element commands are listed in [W3C support](w3c-support.md).

Locator notes:
- Use the Appium locator classes. Selenium's own `By.id`, `By.name` and `By.className` are rewritten to CSS selectors by some
  Selenium clients, which the `DETOX` context rejects (`invalid selector`). The Appium Python client and `AppiumBy` in the Java
  client send `id`, `name` and `class name` as they are.
- `accessibility id` and `id` match Detox's `id` (the `testID` or `accessibilityIdentifier`), `name` matches the
  accessibility label, and `class name` the native class (`UIButton`, not `XCUIElementTypeButton`). `-detox predicate` is
  a custom strategy that the client has to send under that name: `driver.find_element('-detox predicate', "label CONTAINS 'Save'")` in
  Python (see [Elements](elements.md#predicate)). Java's `AppiumBy.custom()` sends `-custom` instead, which the `DETOX` context rejects.

## Python

```python
from appium import webdriver
from appium.options.ios import XCUITestOptions
from appium.webdriver.common.appiumby import AppiumBy

options = XCUITestOptions().load_capabilities({
    'platformName': 'iOS',
    'appium:udid': '<simulator udid>',
    'appium:app': '/path/to/MyApp.app',
    'appium:detox': {'connectTimeout': 60000},
})
driver = webdriver.Remote('http://127.0.0.1:4723', options=options)
try:
    print(driver.contexts)                       # ['NATIVE_APP', 'DETOX']
    driver.switch_to.context('DETOX')            # waits for the app to connect to Detox (from a web view, go via NATIVE_APP first)
    driver.implicitly_wait(5)                    # seconds; applies to finding elements

    field = driver.find_element(AppiumBy.ACCESSIBILITY_ID, 'name-field')
    field.clear()
    field.send_keys('hello')
    assert field.text == 'hello'
    assert field.get_attribute('enabled') == 'true'

    driver.find_element(AppiumBy.NAME, 'Save').click()          # accessibility label
    rows = driver.find_elements(AppiumBy.CLASS_NAME, 'UITableViewCell')
    print(len(rows), rows[0].is_displayed())

    table = driver.find_element(AppiumBy.CLASS_NAME, 'UITableView')
    driver.execute_script('mobile: detoxScroll', {'elementId': table, 'pixels': 300, 'direction': 'down'})

    print(driver.execute_script('mobile: detoxStatus', {}))    # what Detox is waiting on
    print(driver.page_source[:200])                              # Detox view hierarchy

    driver.switch_to.context('NATIVE_APP')                       # back to XCUITest
finally:
    driver.quit()
```

## Java

```java
import io.appium.java_client.AppiumBy;
import io.appium.java_client.ios.IOSDriver;
import io.appium.java_client.ios.options.XCUITestOptions;
import java.net.URL;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.openqa.selenium.WebElement;

XCUITestOptions options = new XCUITestOptions()
    .setUdid("<simulator udid>")
    .setApp("/path/to/MyApp.app")
    .amend("appium:detox", Map.of("connectTimeout", 60000));
IOSDriver driver = new IOSDriver(new URL("http://127.0.0.1:4723"), options);
try {
    System.out.println(driver.getContextHandles());              // [NATIVE_APP, DETOX]
    driver.context("DETOX");                                      // waits for the app to connect to Detox
    driver.manage().timeouts().implicitlyWait(Duration.ofSeconds(5));

    WebElement field = driver.findElement(AppiumBy.accessibilityId("name-field"));
    field.clear();
    field.sendKeys("hello");
    System.out.println(field.getText());
    System.out.println(field.getAttribute("enabled"));

    driver.findElement(AppiumBy.name("Save")).click();           // accessibility label
    List<WebElement> rows = driver.findElements(AppiumBy.className("UITableViewCell"));
    System.out.println(rows.size() + " " + rows.get(0).isDisplayed());

    System.out.println(driver.executeScript("mobile: detoxStatus", Map.of()));
    System.out.println(driver.getPageSource().substring(0, 200));

    driver.context("NATIVE_APP");                                 // back to XCUITest
} finally {
    driver.quit();
}
```

The Java example targets the Appium Java client 9.x.

## Handling errors

A missing element is a normal `NoSuchElementException`; an element that left the screen after it was found is a
`StaleElementReferenceException`; `findElements` returns an empty list and does not throw. Because an element id is
re-matched by its locator and index on every command (see [Elements](elements.md)), find an element again after the screen
changes instead of keeping it.
