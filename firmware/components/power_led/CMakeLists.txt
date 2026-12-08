idf_component_register(
    SRCS "src/power_led.c"
    INCLUDE_DIRS "include"
    REQUIRES esp_driver_gpio log
)
