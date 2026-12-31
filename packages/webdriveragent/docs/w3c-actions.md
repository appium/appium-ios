# W3C actions on iOS

## Input ranges

| Input | Accepted values |
| --- | --- |
| Pause or move duration | Whole milliseconds from 0 to 9,007,199,254,740,991. The smallest positive value is 1 ms. |
| Total pause duration per key source | At most 300,000 ms (5 minutes). |
| Move coordinates | Finite numbers. A pointer-relative offset may be negative. |
| Button | Non-negative safe integer. Use 0 for a primary touch. |
| Pressure | 0 through 1. WDA treats `null` as omitted. |
| Width and height | Finite numbers greater than or equal to 0. |
| Tangential pressure | −1 through 1. |
| Tilt X and Y, twist | Integer degrees. Tilt ranges from −90 to 90 and twist from 0 to 359. |
| Altitude and azimuth | Radians. Altitude ranges from 0 to π/2 and azimuth from 0 to 2π. |

WDA validates pointer properties before sending touches. Validation does
not emulate pen hardware or enable pressure interaction on unsupported
devices.
