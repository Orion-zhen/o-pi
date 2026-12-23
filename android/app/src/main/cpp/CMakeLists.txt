cmake_minimum_required(VERSION ${CMAKE_VERSION})
project(opi LANGUAGES CXX)

add_library(opi SHARED runtime.cpp)
set_property(TARGET opi PROPERTY CXX_SCAN_FOR_MODULES OFF)
target_compile_features(opi PRIVATE cxx_std_20)
target_include_directories(opi SYSTEM PRIVATE "${NODEJS_MOBILE_DIR}/include/node")
target_link_directories(opi PRIVATE "${NODEJS_MOBILE_DIR}/bin/${ANDROID_ABI}")
target_link_libraries(opi PRIVATE node)
