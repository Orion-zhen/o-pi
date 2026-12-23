cmake_minimum_required(VERSION ${CMAKE_VERSION})
project(opi LANGUAGES CXX)

find_path(node_dir "bin/${ANDROID_ABI}/libnode.so"
    HINTS ENV NODEJS_MOBILE_DIR
    PATHS /opt/nodejs-mobile-android /usr/share/nodejs-mobile-android "$ENV{HOME}/.local/share/nodejs-mobile-android"
    NO_CMAKE_FIND_ROOT_PATH NO_CACHE REQUIRED
)

add_library(node SHARED IMPORTED)
set_target_properties(node PROPERTIES
    IMPORTED_LOCATION "${node_dir}/bin/${ANDROID_ABI}/libnode.so"
    INTERFACE_INCLUDE_DIRECTORIES "${node_dir}/include/node"
)

add_library(opi SHARED runtime.cpp)
set_property(TARGET opi PROPERTY CXX_SCAN_FOR_MODULES OFF)
target_compile_features(opi PRIVATE cxx_std_20)
target_link_libraries(opi PRIVATE node)
