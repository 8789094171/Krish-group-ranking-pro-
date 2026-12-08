package com.krish.rankingpro

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.krish.rankingpro.ui.screens.KrishRootApp
import com.krish.rankingpro.ui.theme.KrishRankingProTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            KrishRankingProTheme {
                KrishRootApp()
            }
        }
    }
}
